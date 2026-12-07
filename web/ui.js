import { createApp, h, reactive } from 'vue';
import { fixtureFile } from '../fixture.js';

export function mount({ name, scenarios, upload, allowCancel = false }) {
  const requested = new URLSearchParams(location.search).get('scenario');
  const scenario = Object.hasOwn(scenarios, requested) ? requested : Object.keys(scenarios)[0];
  const proof = reactive({ key: '', requestId: '', events: [], promiseOutcome: null });
  window.proof = proof;
  const state = reactive({ status: 'idle', progress: 0, message: '', canCancel: false });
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
    Object.assign(proof, { key: '', requestId: '', events: [], promiseOutcome: null });
    Object.assign(state, { status: 'uploading', progress: 0, message: '', canCancel: false });
    cancellation = null;
    try {
      const endpoint = '/a/' + name.toLowerCase() + '/api/' + scenario;
      const response = await fetch(endpoint + '/config', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!response.ok) throw Error('Config failed');
      const config = await response.json();
      proof.key = config.key;
      proof.requestId = config.requestId;
      await upload({ config, scenario, file: fixtureFile(), proof,
        progress: ratio => { state.progress = Math.round(ratio * 100); },
        signed(task, partNumbers) { proof.events.push({ type: 'signed', task, partNumbers }); },
        failure(code, partNumber, task) {
          proof.events.push({ type: 's3-error', code, partNumber, task });
          state.message = 'S3 returned ' + code + ' for part ' + partNumber + ' signed by task ' + task + '.';
        },
        ready(fn) { cancelUpload = fn; state.canCancel = allowCancel; },
      });
      state.progress = 100;
      state.status = 'complete';
    } catch {
      if (cancellation) {
        try { await cancellation; state.status = 'cancelled'; }
        catch { state.status = 'failed'; state.message = 'Cleanup could not be confirmed.'; }
      } else {
        state.status = 'failed';
        if (!state.message) state.message = 'The upload could not be completed.';
      }
    } finally { state.canCancel = false; }
  }
  createApp({ setup() { return () => {
    const assignments = new Map();
    for (const event of proof.events) {
      if (event.type !== 'signed' || !event.partNumbers.length) continue;
      if (!assignments.has(event.task)) assignments.set(event.task, new Set());
      for (const number of event.partNumbers) assignments.get(event.task).add(number);
    }
    const signedParts = [...assignments].map(([task, numbers]) =>
      'Task ' + task + ' · ' + [...numbers].sort((a, b) => a - b).join(', '));
    return h('main', [
      h('header', [h('p', { class: 'project' }, 'Fargate signing research'), h('h1', name + ' upload'),
        h('p', scenarios[scenario].description)]),
      h('label', { for: 'scenario' }, 'Scenario'),
      h('select', { id: 'scenario', value: scenario, disabled: state.status === 'uploading',
        onChange: e => { location.search = new URLSearchParams({ scenario: e.target.value }); } },
        Object.entries(scenarios).map(([value, s]) => h('option', { value }, s.title))),
      h('p', { class: 'file' }, ['fixture.bin', h('span', '36 MiB · six parts')]),
      h('div', { class: 'controls' }, [h('button', { 'data-testid': 'start', onClick: start,
        disabled: state.status === 'uploading' }, 'Upload fixture'),
        allowCancel && h('button', { 'data-testid': 'cancel', class: 'secondary', onClick: cancel,
          disabled: !state.canCancel }, 'Cancel')]),
      h('div', { class: 'row' }, [h('label', { for: 'progress' }, 'Progress'), h('span', state.progress + '%')]),
      h('progress', { id: 'progress', 'data-testid': 'progress', max: 100, value: state.progress }),
      h('dl', [h('dt', 'Status'), h('dd', { 'data-testid': 'status', 'aria-live': 'polite' }, state.status),
        h('dt', 'Signed parts'), h('dd', { 'data-testid': 'tasks' }, signedParts.join(' / ') || '—'),
        h('dt', 'Object key'), h('dd', { 'data-testid': 'key' }, proof.key || '—')]),
      state.message && h('p', { role: 'status' }, state.message),
    ]);
  }; } }).mount('#app');
}
