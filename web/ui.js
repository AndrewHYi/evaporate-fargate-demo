import { createApp, h, reactive } from 'vue';
import { fixtureInspector, serverName } from './inspector.js';
import { startTrace } from './trace.js';
import { fixtureFile, HEIGHT, PART_COUNT, WIDTH } from '../fixture.js';

export function mount({ name, scenarios, upload, allowCancel = false }) {
  const requested = new URLSearchParams(location.search).get('scenario');
  const scenario = Object.hasOwn(scenarios, requested) ? requested : Object.keys(scenarios)[0];
  const environment = ['Local HTTP fixture', 'Local MinIO'].includes(window.proofEnvironment)
    ? window.proofEnvironment : 'Fargate signing research';
  const service = { 'Local HTTP fixture': 'Local HTTP fixture', 'Local MinIO': 'MinIO' }[environment] ?? 'S3';
  const proof = reactive({ key: '', requestId: '', configTask: null, events: [], promiseOutcome: null, trace: [] });
  window.proof = proof;
  const state = reactive({ status: 'idle', accepted: new Set(), message: '', canCancel: false, imageUrl: '' });
  const file = fixtureFile();
  let run = 0;
  let cancelUpload;
  let cancellation;
  async function cancel() {
    if (!state.canCancel) return;
    state.canCancel = false;
    cancellation = Promise.resolve().then(cancelUpload);
    try { await cancellation; } catch { state.message = 'Cleanup could not be confirmed.'; }
  }
  async function start() {
    if (state.status === 'uploading') return;
    Object.assign(proof, { key: '', requestId: '', configTask: null, events: [], promiseOutcome: null });
    Object.assign(state, { status: 'uploading', accepted: new Set(), message: '', canCancel: false, imageUrl: '' });
    cancellation = null;
    proof.trace = [];
    const trace = startTrace(name, scenario, ++run, proof.trace);
    trace('Upload started');
    try {
      const endpoint = '/a/' + name.toLowerCase() + '/api/' + scenario;
      trace('Config requested');
      const response = await fetch(endpoint + '/config', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: '{}' });
      trace('Config response', { task: response.headers.get('X-Proof-Task'), status: response.status,
        requestId: response.headers.get('X-Demo-Request-Id') });
      if (!response.ok) throw Error('Config failed');
      const config = await response.json();
      proof.configTask = response.headers.get('X-Proof-Task');
      proof.key = config.key;
      proof.requestId = config.requestId;
      await upload({ config, scenario, file, proof, trace,
        accepted(part) { state.accepted.add(part); },
        signed(task, partNumbers) { proof.events.push({ type: 'signed', task, partNumbers }); },
        failure(code, partNumber, task, status) {
          proof.events.push({ type: 's3-error', code, partNumber, task, status });
          state.message = service + ' rejected part ' + partNumber + ' (HTTP ' + status + ', ' + code + ').';
        },
        ready(fn) {
          cancelUpload = () => { trace('Cancel requested'); return fn(); };
          state.canCancel = allowCancel;
        },
      });
      if (scenario === 'control') {
        try {
          const image = await fetch(endpoint + '/image', { method: 'POST', cache: 'no-store',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: config.key }),
            signal: AbortSignal.timeout(15000) });
          trace('Image link response', { task: image.headers.get('X-Proof-Task'), status: image.status,
            requestId: image.headers.get('X-Demo-Request-Id') });
          if (!image.ok) throw Error('Image unavailable');
          const { url } = await image.json();
          if (!['https:', 'http:'].includes(new URL(url).protocol)) throw Error('Invalid image URL');
          state.imageUrl = url;
        } catch { state.message = 'Upload complete. The link to the stored image is unavailable.'; }
      }
      state.status = 'complete';
    } catch {
      if (!proof.promiseOutcome) trace('Upload setup failed');
      if (cancellation) {
        try { await cancellation; state.status = 'cancelled'; }
        catch { state.status = 'failed'; state.message = 'Cleanup could not be confirmed.'; }
      } else {
        state.status = 'failed';
        if (!state.message) state.message = 'The upload could not be completed.';
      }
    } finally { state.canCancel = false; }
  }
  const source = URL.createObjectURL(file);
  const app = createApp({ setup() { return () => {
    const assignments = new Map();
    for (const event of proof.events) {
      if (event.type !== 'signed' || !event.partNumbers.length) continue;
      if (!assignments.has(event.task)) assignments.set(event.task, new Set());
      for (const number of event.partNumbers) assignments.get(event.task).add(number);
    }
    const signedParts = [...assignments].map(([task, numbers]) =>
      serverName(task) + ' · ' + [...numbers].sort((a, b) => a - b).join(', '));
    const signer = proof.events.findLast(e => e.type === 'signed' && e.partNumbers.includes(PART_COUNT))?.task;
    const compared = proof.configTask && signer;
    const mismatch = compared && proof.configTask !== signer;
    const progress = Math.round(100 * state.accepted.size / PART_COUNT);
    return h('main', [h('div', { class: 'upload-workspace' }, [
      h('header', [h('p', { class: 'project' }, environment), h('h1', name + ' upload'),
        h('p', scenarios[scenario].description)]),
      h('section', { class: ['routing', { mismatch }], 'aria-label': 'Load balancer routing' }, [
        h('h2', { 'data-testid': 'routing' }, compared
          ? (mismatch ? 'The ID and signature came from different servers' : 'The ID and signature match')
          : 'Who signed the upload?'),
        h('p', { 'data-testid': 'credentials' }, proof.configTask
          ? 'The browser got its ID from the ' + serverName(proof.configTask).toLowerCase() + '.' +
            (signer ? ' The ' + serverName(signer).toLowerCase() + ' signed part 6.' : '')
          : 'Start the upload to see which server signs each part.'),
        state.message && h('p', { role: 'status' }, state.message),
      ]),
      h('label', { for: 'scenario' }, 'Scenario'),
      h('select', { id: 'scenario', value: scenario, disabled: state.status === 'uploading',
        onChange: e => { location.search = new URLSearchParams({ scenario: e.target.value }); } },
        Object.entries(scenarios).map(([value, s]) => h('option', { value }, s.title))),
      h('figure', { class: 'source-file' }, [
        h('img', { 'data-testid': 'source-image', src: source, alt: 'Vapor test card selected for upload',
          width: WIDTH, height: HEIGHT }),
        h('figcaption', [h('strong', file.name),
          h('span', WIDTH + ' × ' + HEIGHT + ' pixels · ' + (file.size / 1024 ** 2).toFixed(1) + ' MiB · six parts'),
          state.status === 'complete' && state.imageUrl && h('a', { 'data-testid': 's3-image-link',
            href: state.imageUrl, target: '_blank', rel: 'noreferrer' }, 'Open uploaded image in ' + service),
        ]),
      ]),
      h('div', { class: 'controls' }, [h('button', { 'data-testid': 'start', onClick: start,
        disabled: state.status === 'uploading' }, 'Upload test image'),
        allowCancel && h('button', { 'data-testid': 'cancel', class: 'secondary', onClick: cancel,
          disabled: !state.canCancel }, 'Cancel')]),
      h('div', { class: 'row' }, [h('label', { for: 'progress' }, 'Parts accepted'), h('span', state.accepted.size + ' of ' + PART_COUNT + ' · ' + progress + '%')]),
      h('progress', { id: 'progress', 'data-testid': 'progress', max: 100, value: progress }),
      h('dl', [h('dt', 'Status'), h('dd', { 'data-testid': 'status', 'aria-live': 'polite' }, state.status),
        h('dt', 'Signed parts'), h('dd', { 'data-testid': 'tasks' }, signedParts.join(' / ') || '—'),
        h('dt', 'Object key'), h('dd', { 'data-testid': 'key' }, proof.key || '—')]),
    ]), fixtureInspector(file, proof.trace)]);
  }; } });
  app.onUnmount(() => URL.revokeObjectURL(source));
  app.mount('#app');
}
