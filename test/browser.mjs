import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { fixturePart, PART_COUNT, PART_SIZE } from '../fixture.js';
import { proofServer } from '../server/http.js';
import { sessions } from '../server/sessions.js';
import { signerRoutes } from '../server/signer.js';
import { storage } from './storage.js';

const record = process.env.RECORD_LOCAL === '1';
const viewport = { width: 1080, height: 800 };
for (const scenario of ['control', 'cross']) test('stock Evaporate via Chromium and local S3 fixture: ' + scenario, async t => {
  const s3 = storage();
  const servers = {};
  const issued = new Map();
  const operations = [];
  const config = { demo: 'evaporate', run: 'local', bucket: 'proof-bucket', region: 'us-east-1',
    s3Origin: 'http://proof-bucket.s3.localhost' };
  for (const task of ['A', 'B']) {
    const options = { ...config, task };
    const sign = signerRoutes({ s3, config: options, sessions: sessions(s3, options),
      credentials: async () => ({ accessKeyId: 'local-' + task, secretAccessKey: 'test-only-' + task, sessionToken: 'token-' + task }) });
    const route = async req => {
      const result = await sign(req);
      if (req.action === 'sign') issued.set(result, task);
      return result;
    };
    servers[task.toLowerCase()] = proofServer({ ...options, scenarios: ['control', 'cross'], route });
  }
  const gateway = createServer((req, res) => {
    const app = servers[req.url.split('/')[1]];
    if (app) return app.emit('request', req, res);
    res.statusCode = 404; res.end();
  });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => { gateway.closeAllConnections(); return new Promise(done => gateway.close(done)); });
  const origin = 'http://127.0.0.1:' + gateway.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  await page.addInitScript(() => { window.proofEnvironment = 'Local HTTP fixture'; });
  const errorMessages = [];
  page.on('pageerror', err => errorMessages.push(err.name));
  const md5 = data => createHash('md5').update(data).digest('hex');
  let completed = false;
  let routeError;
  await page.route(config.s3Origin + '/**', async route => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      const key = url.pathname.slice(1);
      const method = request.method();
      const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'ETag' };
      const fulfill = (body, status = 200, extra = {}) => route.fulfill({
        status, headers: { ...cors, 'Content-Type': 'application/xml', ...extra }, body });
      const headers = await request.allHeaders();
      const signature = /Signature=([0-9a-f]{64})$/.exec(headers.authorization)?.[1];
      const signer = issued.get(signature);
      assert.ok(signer, 'browser used returned signature');
      assert.match(headers.authorization, /Credential=local-A\//);
      assert.equal(headers['x-amz-security-token'], 'token-A');
      if (method === 'POST' && url.searchParams.has('uploads')) {
        assert.equal(signer, 'A'); operations.push('start');
        s3.uploads.set(key, { id: 'test-upload', parts: [] });
        return fulfill('<InitiateMultipartUploadResult><UploadId>test-upload</UploadId></InitiateMultipartUploadResult>');
      }
      const upload = s3.uploads.get(key);
      assert.ok(upload); assert.equal(url.searchParams.get('uploadId'), upload.id);
      if (method === 'DELETE') {
        operations.push('abort'); s3.uploads.delete(key); return fulfill('', 204);
      }
      if (method === 'POST') {
        assert.equal(upload.parts.length, PART_COUNT);
        assert.equal(createHash('sha256').update(request.postData()).digest('hex'), headers['x-amz-content-sha256']);
        completed = true; operations.push('complete'); s3.uploads.delete(key);
        return fulfill('<CompleteMultipartUploadResult><ETag>"complete"</ETag></CompleteMultipartUploadResult>');
      }
      assert.equal(method, 'PUT');
      const partNumber = Number(url.searchParams.get('partNumber'));
      operations.push('part-' + partNumber + '-' + signer);
      const etag = md5(fixturePart(partNumber));
      assert.equal(headers['content-md5'], Buffer.from(etag, 'hex').toString('base64'));
      const buffer = request.postDataBuffer();
      assert.equal(buffer.length, PART_SIZE);
      assert.equal(md5(buffer), etag);
      if (signer === 'B') {
        return fulfill('<Error><Code>SignatureDoesNotMatch</Code><Message>Local fixture mismatch</Message></Error>', 403);
      }
      const ETag = '"' + etag + '"';
      upload.parts.push({ ETag, PartNumber: partNumber, Size: PART_SIZE });
      return fulfill('', 200, { ETag });
    } catch (error) { routeError = error; return route.abort(); }
  });
  await page.goto(origin + '/a/evaporate/' + (scenario === 'control' ? '?scenario=control' : ''));
  await page.getByText('Local HTTP fixture', { exact: true }).waitFor();
  assert.equal(await page.locator('#scenario').inputValue(), scenario);
  let capture;
  if (record) {
    const dir = await mkdtemp('recordings/local/.capture-');
    t.after(() => rm(dir, { recursive: true, force: true }));
    capture = join(dir, scenario + '.webm');
    await page.screencast.start({ path: capture, size: viewport });
    await page.waitForTimeout(1500);
  }
  await page.getByTestId('start').click();
  try { await page.waitForFunction(() => ['failed','complete'].includes(document.querySelector('[data-testid=status]').textContent),
    undefined, { timeout: 20_000 }); }
  catch (error) { throw routeError ?? error; }
  if (routeError) throw routeError;
  const result = await page.evaluate(() => ({ status: document.querySelector('[data-testid=status]').textContent,
    events: window.proof.events, outcome: window.proof.promiseOutcome }));
  assert.deepEqual(errorMessages, []);
  assert.equal(completed, scenario === 'control');
  assert.equal(result.status, completed ? 'complete' : 'failed');
  assert.equal(result.outcome, completed ? 'resolved' : 'rejected');
  assert.equal(s3.uploads.size, 0);
  const lastSigner = completed ? 'A' : 'B';
  const firstParts = Array.from({ length: PART_COUNT - 1 }, (_, i) => 'part-' + (i + 1) + '-A');
  assert.deepEqual(operations, ['start', ...firstParts, 'part-' + PART_COUNT + '-' + lastSigner, completed ? 'complete' : 'abort']);
  assert.equal(await page.getByTestId('progress').getAttribute('value'), completed ? '100' : '83');
  assert.equal(await page.getByTestId('credentials').textContent(), 'Browser credentials: task A · Part 6 signer: task ' + lastSigner);
  assert.equal(await page.getByTestId('routing').textContent(),
    completed ? 'Credentials match for part 6' : 'Load balancer credential mismatch');
  if (!completed) {
    assert.ok(result.events.some(e => e.type === 's3-error' && e.partNumber === PART_COUNT &&
      e.code === 'SignatureDoesNotMatch' && e.status === 403 && e.task === 'B'));
    assert.match(await page.getByRole('status').textContent(), /Local HTTP fixture rejected part 6 \(HTTP 403, SignatureDoesNotMatch\)/);
  }
  if (record) {
    await page.waitForTimeout(2000);
    await page.screencast.stop();
    await rename(capture, join('recordings/local', scenario + '.webm'));
  }
});
