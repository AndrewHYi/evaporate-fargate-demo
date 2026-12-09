import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { fixturePart, FILE_SIZE, HEIGHT, MIME_TYPE, NAME, PART_COUNT, PART_SIZE, WIDTH } from '../fixture.js';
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
    const credentials = async () => ({ accessKeyId: 'local-' + task, secretAccessKey: 'test-only-' + task, sessionToken: 'token-' + task });
    const client = new S3Client({ region: config.region, credentials });
    const sign = signerRoutes({ s3, config: options, sessions: sessions(s3, options), credentials,
      presign: (_, command, settings) => getSignedUrl(client, command, settings) });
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
  const consoleRows = [];
  page.on('console', msg => {
    if (msg.type() === 'info' && msg.text().startsWith('[upload trace]')) consoleRows.push(msg.args()[1].jsonValue());
  });
  await page.addInitScript(name => {
    window.proofEnvironment = 'Local HTTP fixture';
    const slice = File.prototype.slice;
    let fixture;
    window.fixtureSlices = { sameFile: true, preview: 0, upload: 0 };
    File.prototype.slice = function(start, end, ...args) {
      if (this.name === name) {
        fixture ??= this;
        if (this !== fixture) window.fixtureSlices.sameFile = false;
        if (end - start === 256) window.fixtureSlices.preview++;
        if (end - start >= 1024 * 1024) window.fixtureSlices.upload++;
      }
      return slice.call(this, start, end, ...args);
    };
  }, NAME);
  const errorMessages = [];
  page.on('pageerror', err => errorMessages.push(err.name));
  const md5 = data => createHash('md5').update(data).digest('hex');
  const receivedParts = [];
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
        assert.equal(signer, 'A'); assert.equal(headers['content-type'], MIME_TYPE); operations.push('start');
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
        const object = Buffer.concat(receivedParts);
        assert.equal(object.length, FILE_SIZE);
        assert.equal(createHash('sha256').update(object).digest('hex'),
          '0efe12a4597c32a36b44e2492a93da121a4bf23c70ea9d8269341334d785636b');
        s3.objects.set(key, object);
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
      receivedParts[partNumber - 1] = buffer;
      const ETag = '"' + etag + '"';
      upload.parts.push({ ETag, PartNumber: partNumber, Size: PART_SIZE });
      return fulfill('', 200, { ETag });
    } catch (error) { routeError = error; return route.abort(); }
  });
  let fetchedImage = false;
  await page.context().route('https://proof-bucket.s3.us-east-1.amazonaws.com/**', async route => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      const bytes = s3.objects.get(url.pathname.slice(1));
      assert.equal(request.method(), 'GET');
      assert.ok(bytes);
      assert.equal(url.searchParams.get('X-Amz-Expires'), '900');
      assert.match(url.searchParams.get('X-Amz-Signature'), /^[a-f0-9]{64}$/);
      assert.equal(url.searchParams.get('response-content-type'), MIME_TYPE);
      assert.equal(url.searchParams.get('response-content-disposition'), 'inline; filename="' + NAME + '"');
      assert.equal(url.searchParams.get('response-cache-control'), 'private, no-store');
      assert.equal(await request.headerValue('referer'), null);
      fetchedImage = true;
      await route.fulfill({ body: bytes, status: 200, headers: { 'Content-Type': MIME_TYPE,
        'Content-Disposition': url.searchParams.get('response-content-disposition'), 'Cache-Control': 'private, no-store' } });
    } catch (error) { routeError = error; await route.abort(); }
  });
  await page.goto(origin + '/a/evaporate/' + (scenario === 'control' ? '?scenario=control' : ''));
  await page.getByText('Local HTTP fixture', { exact: true }).waitFor();
  assert.equal(await page.locator('#scenario').inputValue(), scenario);
  const source = page.getByTestId('source-image');
  const dimensions = image => image.decode().then(() => [image.naturalWidth, image.naturalHeight]);
  assert.deepEqual(await source.evaluate(dimensions), [WIDTH, HEIGHT]);
  assert.ok((await source.getAttribute('src')).startsWith('blob:'));
  assert.equal(await page.getByTestId('s3-image-link').count(), 0);
  await page.getByTestId('hex-sample').waitFor();
  for (const n of [1, PART_COUNT]) {
    await page.getByRole('button', { name: 'Part ' + n, exact: true }).click();
    assert.equal(await page.getByTestId('hex-sample').textContent(),
      Array.from(fixturePart(n).subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join(' '));
  }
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
  const link = page.getByTestId('s3-image-link');
  if (scenario === 'control') {
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.match(await link.getAttribute('rel'), /\bnoreferrer\b/);
    assert.ok(await link.isVisible());
    const opened = page.context().waitForEvent('page');
    await link.click();
    const objectPage = await opened;
    await objectPage.waitForLoadState();
    if (routeError) throw routeError;
    assert.equal(fetchedImage, true);
    assert.deepEqual(await objectPage.locator('img').evaluate(dimensions), [WIDTH, HEIGHT]);
    await objectPage.close();
  } else {
    assert.equal(await link.count(), 0);
    assert.equal(fetchedImage, false);
  }
  const result = await page.evaluate(() => ({ status: document.querySelector('[data-testid=status]').textContent,
    events: window.proof.events, outcome: window.proof.promiseOutcome }));
  assert.deepEqual(errorMessages, []);
  assert.equal(completed, scenario === 'control');
  assert.equal(result.status, completed ? 'complete' : 'failed');
  assert.equal(result.outcome, completed ? 'resolved' : 'rejected');
  assert.equal(s3.uploads.size, 0);
  const lastSigner = completed ? 'A' : 'B';
  const rows = await page.evaluate(() => window.proof.trace);
  const eventsTable = page.getByRole('table', { name: 'Upload events' });
  assert.deepEqual(await eventsTable.locator('tbody tr td:nth-child(2)').allTextContents(), rows.map(row => row.action));
  assert.deepEqual(await Promise.all(consoleRows), rows.map(row => ({ demo: 'Evaporate', scenario, ...row })));
  assert.ok(rows.every((row, i) => row.run === 1 && (!i || rows[i - 1].elapsedMs <= row.elapsedMs)));
  const slices = await page.evaluate(() => window.fixtureSlices);
  assert.equal(slices.sameFile, true);
  assert.equal(slices.preview, 6);
  assert.ok(slices.upload > 0);
  assert.doesNotMatch(JSON.stringify(rows), /https?:|runs\/|AWS4-|X-Amz-|test-only|token-[AB]|local-[AB]|test-upload|Local fixture mismatch/i);
  const apiResponses = rows.filter(row => row.action === 'Config response' || row.action === 'Image link response' || /^Sign .+ response$/.test(row.action));
  assert.ok(apiResponses.every(row => typeof row.requestId === 'string' && /^[a-f0-9-]{36}$/.test(row.requestId)));
  assert.equal(new Set(apiResponses.map(row => row.requestId)).size, apiResponses.length);
  assert.deepEqual(rows.filter(row => row.requestId), apiResponses);
  const ids = page.locator('.request-id');
  assert.equal(await ids.count(), apiResponses.length);
  await ids.first().getByText('Request ID').click();
  assert.equal(await ids.first().locator('code').innerText(), apiResponses[0].requestId);
  assert.ok(rows.some(row => row.action === 'Config response' && row.task === 'A' && row.status === 200));
  assert.ok(rows.some(row => row.action === 'S3 initiate response' && row.task === 'A' && row.status === 200));
  const puts = rows.filter(row => row.action === 'S3 PUT response');
  assert.deepEqual(puts.map(({ task, part, status }) => [task, part, status]), Array.from({ length: 6 }, (_, i) =>
    [i === 5 ? lastSigner : 'A', i + 1, !completed && i === 5 ? 403 : 200]));
  assert.ok(rows.some(row => row.action === (completed ? 'S3 complete response' : 'S3 abort response') &&
    row.task === 'A' && row.status === (completed ? 200 : 204)));
  assert.ok(rows.some(row => row.action === 'Upload promise ' + result.outcome));
  if (!completed) {
    assert.equal(puts.at(-1).code, 'SignatureDoesNotMatch');
    assert.ok(rows.some(row => row.action === 'Cancel after rejection'));
  }
  const firstParts = Array.from({ length: PART_COUNT - 1 }, (_, i) => 'part-' + (i + 1) + '-A');
  assert.deepEqual(operations, ['start', ...firstParts, 'part-' + PART_COUNT + '-' + lastSigner, completed ? 'complete' : 'abort']);
  assert.equal(await page.getByTestId('progress').getAttribute('value'), completed ? '100' : '83');
  assert.equal(await page.getByTestId('credentials').textContent(), 'The browser got its ID from the first server. The ' + (completed ? 'first' : 'second') + ' server signed part 6.');
  assert.equal(await page.getByTestId('routing').textContent(),
    completed ? 'The ID and signature match' : 'The ID and signature came from different servers');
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
  if (completed && !record) {
    await page.route('**/control/image', route => route.fulfill({ status: 503, body: '{}' }));
    await page.getByTestId('start').click();
    assert.equal(await link.count(), 0);
    await page.getByRole('status').filter({ hasText: 'link to the stored image is unavailable' }).waitFor();
    assert.equal(await page.getByTestId('status').textContent(), 'complete');
    assert.equal(await link.count(), 0);
  }
});

if (!record) test('Before navigation labels each registered uploader as After', async t => {
  const server = proofServer({ demo: 'evaporate', task: 'A', scenarios: ['cross', 'control'] });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const catalog = [{ id: 'serial-fetch', label: 'Serial Fetch' }, { id: 'test-uploader', label: 'Test Uploader' }];
  await page.route(origin + '/a/sublimate/implementations.json', route => route.fulfill({ json: catalog }));
  await page.goto(origin + '/a/evaporate/?scenario=cross');

  const nav = page.getByRole('navigation', { name: 'Demo apps' });
  const gallery = nav.getByRole('link', { name: 'Candidate implementations', exact: true });
  assert.equal(await gallery.getAttribute('href'), 'https://andrewyi.xyz/nr-fargate-lb-sign-research/candidates.html');
  assert.equal(await nav.getByRole('link', { name: 'Before · EvaporateJS' }).getAttribute('aria-current'), 'page');
  assert.equal(await nav.getByRole('link', { name: 'After · Sublimate' }).getAttribute('href'), '/a/sublimate/?scenario=success');
  for (const { id, label } of catalog) {
    const link = nav.getByRole('link', { name: 'After · ' + label, exact: true });
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), '/a/sublimate/?scenario=success&implementation=' + id);
  }
});
