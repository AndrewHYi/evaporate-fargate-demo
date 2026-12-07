import Evaporate from 'evaporate';
import { md5 } from '@noble/hashes/legacy';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { PART_SIZE } from '../fixture.js';
import { mount } from './ui.js';

mount({ name: 'Evaporate', scenarios: {
  control: { title: 'Task A throughout', description: 'Task A configures the browser and signs every S3 request.' },
  cross: { title: 'Part 1 signed by task B', description: 'The browser uses task A’s configuration. Task B signs the first part.' },
}, upload: async ({ config, scenario, proof, file, progress, signed, failure }) => {
  const instance = await Evaporate.create({
    aws_key: config.accessKeyId, awsRegion: config.region, bucket: config.bucket,
    aws_url: config.s3Origin, cloudfront: true, computeContentMd5: true, awsSignatureVersion: '4',
    logging: false, mockLocalStorage: true, partSize: PART_SIZE, maxConcurrentParts: 1, progressIntervalMS: 100,
    cryptoMd5Method: data => btoa(String.fromCharCode(...md5(new Uint8Array(data)))),
    cryptoHexEncodedHash256: data => bytesToHex(sha256(typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data))),
    async customAuthMethod(_params, _headers, encoded, date, canonical) {
      const match = /^partNumber=(\d+)&/.exec(canonical.split('\n')[2]);
      const part = match && Number(match[1]);
      const task = scenario === 'cross' && part === 1 ? 'b' : 'a';
      const result = await fetch('/' + task + '/evaporate/api/' + scenario + '/sign', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stringToSign: decodeURIComponent(encoded), date, canonical }),
      });
      if (!result.ok) throw Error('Signing declined');
      signed(result.headers.get('X-Proof-Task'), part ? [part] : []);
      return result.text();
    },
  });
  // Evaporate retries a rejected part indefinitely. Observe the real S3 failure before stopping that retry.
  const nativeOpen = XMLHttpRequest.prototype.open;
  let cleanup;
  if (scenario === 'cross') XMLHttpRequest.prototype.open = function(method, url, ...args) {
    const target = new URL(url, location.href);
    if (method === 'PUT' && target.origin === config.s3Origin && target.pathname === '/' + config.key &&
        target.searchParams.get('partNumber') === '1') {
      this.addEventListener('load', () => {
        if (this.status < 400 || cleanup) return;
        const xml = new DOMParser().parseFromString(this.responseText, 'application/xml');
        const code = xml.querySelector('Error > Code')?.textContent ?? '';
        if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(code)) return;
        const task = proof.events.findLast(e => e.type === 'signed' && e.partNumbers.includes(1))?.task;
        failure(code, 1, task);
        cleanup = instance.cancel().catch(() => {});
      });
    }
    return nativeOpen.call(this, method, url, ...args);
  };
  try {
    await instance.add({ name: config.key, file, progress,
      xAmzHeadersAtInitiate: { 'x-amz-security-token': config.sessionToken },
      xAmzHeadersCommon: { 'x-amz-security-token': config.sessionToken },
    }).then(value => { proof.promiseOutcome = 'resolved'; return value; },
      error => { proof.promiseOutcome = 'rejected'; throw error; });
  } finally {
    if (scenario === 'cross') XMLHttpRequest.prototype.open = nativeOpen;
    if (cleanup) await cleanup;
  }
} });
