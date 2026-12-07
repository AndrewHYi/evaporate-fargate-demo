import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { requireCondition } from './http.js';

const lifetime = 45 * 60 * 1000;
export function sessions(s3, { bucket, run, demo }) {
  const cookieName = demo + '_proof';
  const stateKey = (secret) => 'runs/' + run + '/state/' + demo + '/' +
    createHash('sha256').update(secret).digest('hex') + '.json';
  async function save(session) {
    const result = await s3.send(new PutObjectCommand({
      Bucket: bucket, Key: session.storage, ContentType: 'application/json',
      Body: JSON.stringify(session.value), ...(session.etag ? { IfMatch: session.etag } : { IfNoneMatch: '*' }),
    }));
    session.etag = result.ETag;
  }
  return {
    save,
    async issue(scenario, response, extra = {}) {
      const secret = randomBytes(32).toString('hex');
      const requestId = randomUUID();
      const key = 'runs/' + run + '/' + scenario + '/' + requestId + '/fixture.bin';
      const session = { storage: stateKey(secret), value: { scenario, requestId, key,
        expires: Date.now() + lifetime, status: 'new', ...extra } };
      await save(session);
      response.setHeader('Set-Cookie', cookieName + '=' + secret +
        '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + lifetime / 1000);
      return { requestId, key };
    },
    token(request) {
      const cookie = (request.headers.cookie || '').split('; ').find(x => x.startsWith(cookieName + '='));
      const secret = cookie?.slice(cookieName.length + 1);
      requireCondition(/^[a-f0-9]{64}$/.test(secret ?? ''), 403, 'Missing proof session');
      return secret;
    },
    async read(secret, scenario) {
      const storage = stateKey(secret);
      let result;
      try { result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: storage })); }
      catch (error) {
        if ([403, 404].includes(error.$metadata?.httpStatusCode))
          requireCondition(false, 403, 'Unknown proof session');
        throw error;
      }
      const value = JSON.parse(await result.Body.transformToString());
      requireCondition(value.scenario === scenario && value.expires > Date.now(), 403, 'Expired or mismatched proof session');
      return { storage, etag: result.ETag, value };
    },
  };
}
