import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { proofServer, Problem } from '../server/http.js';

test('API logs correlate responses without retaining private request or response data', async t => {
  const rows = [];
  const server = proofServer({ demo: 'demo', task: 'B', scenarios: ['cross'],
    route: ({action}) => {
      if (action === 'sign') throw new Problem(403, 'Private error detail');
      return action === 'image' ? { url: 'https://example.invalid/Private?signed=value' } : { sessionToken: 'Private response' };
    }, log: line => rows.push(JSON.parse(line)) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  await fetch(origin + '/healthz');
  for (const [action, status] of [['config', 200], ['sign', 403], ['image', 200]]) {
    const response = await fetch(origin + '/b/demo/api/cross/' + action, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'Private cookie' },
      body: JSON.stringify({key: 'Private object key'}) });
    const requestId = response.headers.get('X-Demo-Request-Id');
    assert.match(requestId, /^[0-9a-f-]{36}$/);
    assert.equal(response.status, status);
    assert.equal(rows.at(-1).elapsedMs >= 0, true);
    assert.deepEqual(rows.at(-1), {event: 'upload-api', demo: 'demo', scenario: 'cross', task: 'B',
      action, requestId, status, elapsedMs: rows.at(-1).elapsedMs});
  }
  assert.equal(rows.length, 3);
  assert.doesNotMatch(JSON.stringify(rows), /Private|https:|signed=value/);
  assert.notEqual(rows[0].requestId, rows[1].requestId);
});
