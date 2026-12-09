import Evaporate from 'evaporate';
import { md5 } from '@noble/hashes/legacy';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { MIME_TYPE, PART_COUNT, PART_SIZE } from '../fixture.js';
import { observeRequest, storageErrorCode } from './trace.js';
import { mount } from './ui.js';

function operation(method, query) {
  if (method === 'POST' && query.has('uploads')) return 'initiate';
  if (!query.has('uploadId')) return;
  if (method === 'DELETE') return 'abort';
  if (method === 'POST') return 'complete';
  if (method === 'PUT') {
    const part = Number(query.get('partNumber'));
    if (Number.isInteger(part) && part >= 1 && part <= PART_COUNT) return 'PUT';
  }
}

mount({ name: 'Evaporate', scenarios: {
  cross: { title: 'A different server signs the last part', description: 'A busy app can spread requests across two servers. Either server can give your browser permission to upload. On the last part, the original uploader uses an ID from the first server with a signature from the second. Storage rejects that part.' },
  control: { title: 'One server signs every part', description: 'The same server gives the browser its ID and signs all six parts. The ID and signature match, so storage accepts the whole image.' },
}, upload: async ({ config, scenario, proof, file, accepted, signed, failure, trace }) => {
  const signers = new Map();
  const attempted = new Set();
  const instance = await Evaporate.create({
    aws_key: config.accessKeyId, awsRegion: config.region, bucket: config.bucket,
    aws_url: config.s3Origin, cloudfront: true, computeContentMd5: true, awsSignatureVersion: '4',
    logging: false, mockLocalStorage: true, partSize: PART_SIZE, maxConcurrentParts: 1, progressIntervalMS: 100,
    cryptoMd5Method: data => btoa(String.fromCharCode(...md5(new Uint8Array(data)))),
    cryptoHexEncodedHash256: data => bytesToHex(sha256(typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data))),
    async customAuthMethod(_params, _headers, encoded, date, canonical) {
      const [method, , query] = canonical.split('\n', 3);
      const params = new URLSearchParams(query);
      const op = operation(method, params);
      const part = op === 'PUT' ? Number(params.get('partNumber')) : undefined;
      const id = part ?? op;
      const route = scenario === 'cross' && part === PART_COUNT ? 'b' : 'a';
      const label = 'Sign ' + (op ?? 'request');
      trace(label + (attempted.has(id) ? ' retry requested' : ' requested'), { part });
      attempted.add(id);
      let result;
      try {
        result = await fetch('/' + route + '/evaporate/api/' + scenario + '/sign', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stringToSign: decodeURIComponent(encoded), date, canonical }),
        });
      } catch (error) { trace(label + ' network error', { part }); throw error; }
      const task = result.headers.get('X-Proof-Task');
      trace(label + ' response', { task, part, status: result.status, requestId: result.headers.get('X-Demo-Request-Id') });
      if (!result.ok) throw Error('Signing declined');
      signers.set(id, task);
      signed(task, part ? [part] : []);
      return result.text();
    },
  });
  const nativeOpen = XMLHttpRequest.prototype.open;
  let cleanup;
  XMLHttpRequest.prototype.open = function(method, url, ...args) {
    const target = new URL(url, location.href);
    if (target.origin === config.s3Origin && target.pathname === '/' + config.key) {
      const op = operation(method, target.searchParams);
      const part = op === 'PUT' ? Number(target.searchParams.get('partNumber')) : undefined;
      const task = signers.get(part ?? op);
      if (op) observeRequest(this, trace, 'S3 ' + op, { task, part }, { storage: true });
      if (part) this.addEventListener('load', () => {
        if (this.status === 200) { accepted(part); return; }
        if (scenario !== 'cross' || part !== PART_COUNT || this.status < 400 || cleanup) return;
        const code = storageErrorCode(this);
        if (!code || !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(code)) return;
        failure(code, part, task, this.status);
        trace('Cancel after rejection', { task, part });
        cleanup = instance.cancel().catch(() => {});
      });
    }
    return nativeOpen.call(this, method, url, ...args);
  };
  try {
    await instance.add({ name: config.key, file,
      xAmzHeadersAtInitiate: { 'content-type': MIME_TYPE, 'x-amz-security-token': config.sessionToken },
      xAmzHeadersCommon: { 'x-amz-security-token': config.sessionToken },
    }).then(() => { proof.promiseOutcome = 'resolved'; trace('Upload promise resolved'); },
      error => { proof.promiseOutcome = 'rejected'; trace('Upload promise rejected'); throw error; });
  } finally {
    if (cleanup) await cleanup;
    XMLHttpRequest.prototype.open = nativeOpen;
  }
} });

// A standalone stock demo works without a paired implementation host.
async function showCandidates() {
  const response = await fetch('/a/sublimate/implementations.json');
  if (!response.ok) return;
  const entries = await response.json();
  const readme = document.querySelector('.demo-nav a:last-child');
  for (const {id, label} of entries) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id) || typeof label !== 'string') continue;
    const link = document.createElement('a');
    link.href = '/a/sublimate/?' + new URLSearchParams({scenario: 'success', implementation: id});
    link.textContent = 'After · ' + label;
    readme.before(link);
  }
}
showCandidates().catch(() => { /* The two baseline links are always available. */ });
