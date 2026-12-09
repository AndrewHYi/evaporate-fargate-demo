import { computed, h, ref, shallowRef, watch } from 'vue';
import { PART_COUNT, PART_SIZE } from '../fixture.js';

export const serverName = task => task === 'A' ? 'First server' : 'Second server';

const SAMPLE_WIDTH = 32;
const SAMPLE_HEIGHT = 8;
const SAMPLE_SIZE = SAMPLE_WIDTH * SAMPLE_HEIGHT;
const hex = (value, width = 2) => value.toString(16).padStart(width, '0');

// Each pixel is one byte, in file order from left to right and top to bottom.
function paintSample(canvas, bytes) {
  if (!canvas || !bytes) return;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(SAMPLE_WIDTH, SAMPLE_HEIGHT);
  bytes.forEach((byte, index) => image.data.set([byte, byte, byte, 255], index * 4));
  context.putImageData(image, 0, 0);
}

const SampleCanvas = ({ bytes }) => h('canvas', {
  width: SAMPLE_WIDTH, height: SAMPLE_HEIGHT, 'aria-hidden': 'true',
  ref: canvas => paintSample(canvas, bytes),
});

const putLabels = new Map([
  ['S3 PUT started', 'Sending'], ['S3 PUT interrupted', 'Stopped'],
  ['S3 PUT timed out', 'Timed out'], ['S3 PUT network error', 'Error'],
]);

const BytePreview = {
  props: ['file', 'rows'],
  setup(props) {
    const samples = shallowRef([]);
    const readError = ref(false);
    const selected = ref(0);
    const partStates = computed(() => {
      const states = Array(PART_COUNT).fill(props.rows.length ? 'Waiting' : 'Ready');
      for (const { action, part, status } of props.rows) {
        if (!part) continue;
        if (action === 'S3 PUT response') {
          if (status >= 200 && status < 300) states[part - 1] = 'Accepted';
          else if (status >= 400) states[part - 1] = 'Rejected';
          else states[part - 1] = 'HTTP ' + status;
        } else if (putLabels.has(action)) states[part - 1] = putLabels.get(action);
      }
      return states;
    });
    watch(() => props.file, async (file, previous, onCleanup) => {
      let active = true;
      onCleanup(() => { active = false; });
      samples.value = [];
      readError.value = false;
      selected.value = 0;
      if (!file) return;
      try {
        const data = await Promise.all(Array.from({ length: PART_COUNT }, async (_, index) => {
          const start = index * PART_SIZE;
          return new Uint8Array(await file.slice(start, start + SAMPLE_SIZE).arrayBuffer());
        }));
        if (active) samples.value = data;
      } catch {
        if (active) readError.value = true;
      }
    }, { immediate: true });

    return () => {
      const sample = samples.value[selected.value];
      return h('section', { class: 'byte-preview', 'aria-labelledby': 'byte-preview-title' }, [
        h('h2', { id: 'byte-preview-title' }, 'Image file bytes'),
        h('p', { class: 'inspector-hint' }, 'Each tile shows the first 256 bytes of a part from the source image file. Lighter pixels represent larger byte values.'),
        sample ? h('div', [
          h('div', { class: 'part-tiles', role: 'group', 'aria-label': 'Inspect a file part' },
            samples.value.map((bytes, index) => h('button', {
              class: 'part-tile', type: 'button', key: index, 'aria-pressed': index === selected.value,
              'aria-label': 'Part ' + (index + 1), 'aria-describedby': 'part-state-' + index,
              onClick: () => { selected.value = index; },
            }, [
              h(SampleCanvas, { bytes }), h('span', 'Part ' + (index + 1)),
              h('span', { class: 'part-state', id: 'part-state-' + index, 'data-state': partStates.value[index] }, partStates.value[index]),
            ]))),
          h('div', { class: 'hex-sample', 'aria-live': 'polite', 'aria-atomic': 'true' }, [
            h('p', ['Part ' + (selected.value + 1) + ' · First 16 bytes at offset ',
              h('code', '0x' + hex(selected.value * PART_SIZE, 8))]),
            h('code', { class: 'hex-values', 'data-testid': 'hex-sample' },
              Array.from(sample.subarray(0, 16), byte => hex(byte)).join(' ')),
          ]),
        ]) : h('p', { class: 'inspector-hint' }, readError.value ? 'Could not read the file.' : 'Reading file…'),
      ]);
    };
  },
};

const DeveloperTrace = {
  props: ['rows'],
  setup(props) {
    const viewport = ref(null);
    let followLatest = true;
    watch(() => [props.rows, props.rows.length], ([rows], [previous]) => {
      if (rows !== previous) followLatest = true;
      if (followLatest && viewport.value) viewport.value.scrollTop = viewport.value.scrollHeight;
    }, { flush: 'post' });

    return () => h('section', { class: 'developer-trace', 'aria-labelledby': 'trace-title' }, [
      h('div', { class: 'trace-heading' }, [h('h2', { id: 'trace-title' }, 'Request log'),
        h('span', props.rows.length + (props.rows.length === 1 ? ' event' : ' events'))]),
      props.rows.length ? h('div', { ref: viewport, class: 'trace-scroll', role: 'region',
        'aria-label': 'Chronological upload events', tabindex: 0,
        onScroll: ({ currentTarget: box }) => { followLatest = box.scrollHeight - box.scrollTop - box.clientHeight < 3; },
      }, [h('table', { class: 'trace-table', 'aria-label': 'Upload events' }, [
        h('thead', h('tr', ['Elapsed', 'Action', 'Details'].map(label => h('th', { scope: 'col' }, label)))),
        h('tbody', props.rows.map((row, index) => h('tr', { key: index }, [
          h('td', { class: 'trace-time' }, row.elapsedMs + ' ms'), h('td', row.action),
          h('td', { class: 'trace-details' }, [
            row.task && h('span', serverName(row.task)), row.part && h('span', 'Part ' + row.part),
            row.status && h('span', { class: ['trace-status', { 'http-error': row.status >= 400 }] }, 'HTTP ' + row.status),
            row.code && h('code', row.code),
            row.requestId && h('details', { class: 'request-id' }, [
              h('summary', 'Request ID'), h('code', row.requestId),
            ]),
          ]),
        ]))),
      ])]) : h('p', { class: 'trace-empty' }, 'Start an upload to see its events.'),
    ]);
  },
};

export function fixtureInspector(file, rows) {
  return h('aside', { class: 'upload-inspector', 'aria-label': 'Fixture and upload inspector' }, [
    h(BytePreview, { file, rows }), h(DeveloperTrace, { rows }),
  ]);
}
