import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { signerRoutes } from '../server/signer.js';
import { sessions } from '../server/sessions.js';
import { storage } from './storage.js';

const digest = text => createHash('sha256').update(text).digest('hex');
test('only an authorized fixture canonical request can receive a signature', async () => {
  const s3 = storage();
  const config = { demo: 'evaporate', bucket: 'proof-bucket', region: 'us-east-1', run: 'fixture', task: 'A' };
  const date = '20260421T130000Z';
  const response = { setHeader(name, value) { this[name] = value; } };
  const route = signerRoutes({ config, s3, sessions: sessions(s3, config),
    credentials: async () => ({ accessKeyId: 'local-A', secretAccessKey: 'test-a', sessionToken: 'token-a' }),
    now: () => Date.parse('2026-04-21T13:00:00Z') });
  const req = { request: { headers: {} }, response, scenario: 'control' };
  const { key, ...publicConfig } = await route({ ...req, action: 'config', body: { s3Origin: 'http://unused.localhost' } });
  assert.equal(publicConfig.s3Origin, 'https://proof-bucket.s3.us-east-1.amazonaws.com');
  assert.ok(!Object.hasOwn(publicConfig, 'secretAccessKey'));
  req.request.headers.cookie = response['Set-Cookie'].split(';')[0];
  const original = ['POST', '/' + key, 'uploads=',
    'host:proof-bucket.s3.us-east-1.amazonaws.com\nx-amz-date:' + date + '\nx-amz-security-token:token-a\n',
    'host;x-amz-date;x-amz-security-token', digest('')].join('\n');
  const sign = (canonical, hash = digest(canonical), stamp = date) => route({ ...req, action: 'sign',
    body: { canonical, date: stamp, stringToSign: ['AWS4-HMAC-SHA256', stamp, '20260421/us-east-1/s3/aws4_request', hash].join('\n') } });
  assert.match(await sign(original), /^[0-9a-f]{64}$/);
  for (const bad of [original.replace(key, 'elsewhere'), original.replace('token-a', 'token-b'),
    original.replace('uploads=', 'delete='), original.replace('proof-bucket.', 'different.'),
    original.replace('host:', 'x-amz-acl:public-read\nhost:'), original.replace('POST', 'GET'),
    original.replace(digest(''), digest('something else'))]) {
    await assert.rejects(sign(bad), { status: 403 });
  }
  await assert.rejects(sign(original, digest('unverified string')), { status: 403 });
  await assert.rejects(sign(original, digest(original), '20260101T000000Z'), { status: 403 });
  await assert.rejects(route({ ...req, action: 'sign', scenario: 'cross', body: {} }), { status: 403 });
  req.request.headers.cookie = '';
  await assert.rejects(sign(original), { status: 403 });
});
