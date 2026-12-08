import { createHash, createHmac } from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, ListPartsCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { fixturePart, FILE_SIZE, MIME_TYPE, NAME, PART_COUNT, PART_SIZE } from '../fixture.js';
import { requireCondition } from './http.js';

const digest = data => createHash('sha256').update(data).digest('hex');
const sign = (key, value) => createHmac('sha256', key).update(value).digest();
const md5 = Array.from({ length: PART_COUNT }, (_, i) =>
  createHash('md5').update(fixturePart(i + 1)).digest('base64'));
const forbidden = condition => requireCondition(condition, 403, 'Request is outside the fixture signing scope');

function proofOperation(method, query) {
  if (method === 'POST' && query === 'uploads=') return { type: 'initiate' };
  const params = new URLSearchParams(query);
  const uploadId = params.get('uploadId');
  forbidden(typeof uploadId === 'string' && /^[a-zA-Z0-9._~+/=-]{1,1024}$/.test(uploadId));
  const encoded = encodeURIComponent(uploadId);
  if (method === 'PUT') {
    const part = Number(params.get('partNumber'));
    forbidden(Number.isInteger(part) && part >= 1 && part <= PART_COUNT &&
      query === 'partNumber=' + part + '&uploadId=' + encoded);
    return { type: 'part', uploadId, part };
  }
  forbidden(query === 'uploadId=' + encoded && ['DELETE', 'POST'].includes(method));
  return { type: method === 'DELETE' ? 'abort' : 'complete', uploadId };
}

export function signerRoutes({ s3, config, sessions, credentials, presign = getSignedUrl, now = Date.now }) {
  const { region, bucket, task } = config;
  const s3Origin = config.s3Origin ?? 'https://' + bucket + '.s3.' + region + '.amazonaws.com';
  const host = new URL(s3Origin).host;
  return async ({ scenario, action, body, request, response }) => {
    if (action === 'config') {
      forbidden(task === 'A');
      const cred = await credentials();
      requireCondition(typeof cred.sessionToken === 'string' && cred.sessionToken.length > 0, 503,
        'Temporary role credentials required');
      const issued = await sessions.issue(scenario, response, { tokenDigest: digest(cred.sessionToken) });
      return { ...issued, region, bucket, s3Origin,
        accessKeyId: cred.accessKeyId, sessionToken: cred.sessionToken };
    }
    requireCondition(action === 'sign' || action === 'image', 404);
    const session = (await sessions.read(sessions.token(request), scenario)).value;
    if (action === 'image') {
      requireCondition(task === 'A' && scenario === 'control' && body.key === session.key, 403, 'Image outside this proof session');
      const object = { Bucket: bucket, Key: session.key };
      let head;
      try { head = await s3.send(new HeadObjectCommand(object)); }
      catch (error) {
        if ([403, 404].includes(error.$metadata?.httpStatusCode)) {
          requireCondition(false, 409, 'Completed image unavailable');
        }
        throw error;
      }
      requireCondition(head.ContentLength === FILE_SIZE, 409, 'Completed image size mismatch');
      const expiresIn = Math.min(900, Math.floor((session.expires - now()) / 1000));
      requireCondition(expiresIn > 0, 403, 'Proof session expired');
      const url = await presign(s3, new GetObjectCommand({ ...object,
        ResponseContentType: MIME_TYPE, ResponseContentDisposition: 'inline; filename="' + NAME + '"',
        ResponseCacheControl: 'private, no-store',
      }), { expiresIn });
      return { url };
    }
    const { canonical, date, stringToSign } = body;
    forbidden(typeof canonical === 'string' && typeof date === 'string' && /^\d{8}T\d{6}Z$/.test(date));
    const iso = date.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z');
    forbidden(Math.abs(now() - Date.parse(iso)) <= 120_000);
    const [method, path, query, ...rest] = canonical.split('\n');
    forbidden(path === '/' + session.key);
    const op = proofOperation(method, query);
    forbidden(task === (scenario === 'cross' && op.part === PART_COUNT ? 'B' : 'A'));
    const tokenLine = rest.find(value => value.startsWith('x-amz-security-token:'));
    const token = tokenLine?.slice('x-amz-security-token:'.length);
    forbidden(token && digest(token) === session.tokenDigest);
    const headers = { host, 'x-amz-date': date, 'x-amz-security-token': token };
    let payload = digest('');
    if (op.type === 'initiate') headers['content-type'] = MIME_TYPE;
    if (op.type === 'part') {
      headers['content-md5'] = md5[op.part - 1];
      payload = 'UNSIGNED-PAYLOAD';
    }
    if (op.type === 'complete') headers['content-type'] = 'application/xml; charset=UTF-8';
    if (op.uploadId) {
      // S3 checks that the upload ID belongs to the key authorized by this cookie.
      const { Parts = [] } = await s3.send(new ListPartsCommand({ Bucket: bucket, Key: session.key, UploadId: op.uploadId }));
      if (op.type === 'complete') {
        forbidden(Parts.length === PART_COUNT && Parts.every((p, i) => p.PartNumber === i + 1 && p.Size === PART_SIZE &&
          typeof p.ETag === 'string' && /^"[a-fA-F0-9]{32}"$/.test(p.ETag)));
        const parts = Parts.map(p => '<Part><PartNumber>' + p.PartNumber + '</PartNumber><ETag>' + p.ETag + '</ETag></Part>');
        payload = digest('<CompleteMultipartUpload>' + parts.join('') + '</CompleteMultipartUpload>');
      }
    }
    const names = Object.keys(headers).sort();
    const headerText = names.map(name => name + ':' + headers[name]).join('\n');
    const expected = [method, '/' + session.key, query, headerText + '\n', names.join(';'), payload].join('\n');
    forbidden(canonical === expected);
    const day = date.slice(0, 8);
    const scope = day + '/' + region + '/s3/aws4_request';
    const authorizedString = ['AWS4-HMAC-SHA256', date, scope, digest(expected)].join('\n');
    forbidden(authorizedString === stringToSign);
    const cred = await credentials();
    const key = sign(sign(sign(sign('AWS4' + cred.secretAccessKey, day), region), 's3'), 'aws4_request');
    return sign(key, authorizedString).toString('hex');
  };
}
