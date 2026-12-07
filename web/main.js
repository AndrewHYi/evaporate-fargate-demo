import Evaporate from 'evaporate';
import { md5 } from '@noble/hashes/legacy';
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { PART_COUNT, PART_SIZE } from '../fixture.js';
import { mount } from './ui.js';

mount({ name: 'Evaporate', scenarios: {
  cross: { title: 'Switch to task B for part 6', description: 'The load balancer routes parts 1–5 to signer A and part 6 to signer B. The browser keeps task A’s credentials.' },
  control: { title: 'Stay on task A', description: 'The load balancer sends configuration and all six part signing requests to task A.' },
}, upload: async ({ config, scenario, proof, file, accepted, signed, failure }) => {
  const instance = await Evaporate.create({
    aws_key: config.accessKeyId, awsRegion: config.region, bucket: config.bucket,
    aws_url: config.s3Origin, cloudfront: true, computeContentMd5: true, awsSignatureVersion: '4',
    logging: false, mockLocalStorage: true, partSize: PART_SIZE, maxConcurrentParts: 1, progressIntervalMS: 100,
    cryptoMd5Method: data => btoa(String.fromCharCode(...md5(new Uint8Array(data)))),
    cryptoHexEncodedHash256: data => bytesToHex(sha256(typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data))),
    async customAuthMethod(_params, _headers, encoded, date, canonical) {
      const match = /^partNumber=(\d+)&/.exec(canonical.split('\n')[2]);
      const part = match && Number(match[1]);
      const task = scenario === 'cross' && part === PART_COUNT ? 'b' : 'a';
      const result = await fetch('/' + task + '/evaporate/api/' + scenario + '/sign', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stringToSign: decodeURIComponent(encoded), date, canonical }),
      });
      if (!result.ok) throw Error('Signing declined');
      signed(result.headers.get('X-Proof-Task'), part ? [part] : []);
      return result.text();
    },
  });
  // Count a part only after its PUT is accepted. Evaporate's byte counter also includes in-flight parts.
  const nativeOpen = XMLHttpRequest.prototype.open;
  let cleanup;
  XMLHttpRequest.prototype.open = function(method, url, ...args) {
    const target = new URL(url, location.href);
    const part = Number(target.searchParams.get('partNumber'));
    if (method === 'PUT' && target.origin === config.s3Origin && target.pathname === '/' + config.key &&
        Number.isInteger(part) && part >= 1 && part <= PART_COUNT) {
      this.addEventListener('load', () => {
        if (this.status === 200) { accepted(part); return; }
        if (scenario !== 'cross' || part !== PART_COUNT || this.status < 400 || cleanup) return;
        const xml = new DOMParser().parseFromString(this.responseText, 'application/xml');
        const code = xml.querySelector('Error > Code')?.textContent ?? '';
        if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(code)) return;
        const task = proof.events.findLast(e => e.type === 'signed' && e.partNumbers.includes(part))?.task;
        failure(code, part, task, this.status);
        // Stop Evaporate's retry loop only after the observed rejection.
        cleanup = instance.cancel().catch(() => {});
      });
    }
    return nativeOpen.call(this, method, url, ...args);
  };
  try {
    await instance.add({ name: config.key, file,
      xAmzHeadersAtInitiate: { 'x-amz-security-token': config.sessionToken },
      xAmzHeadersCommon: { 'x-amz-security-token': config.sessionToken },
    }).then(value => { proof.promiseOutcome = 'resolved'; return value; },
      error => { proof.promiseOutcome = 'rejected'; throw error; });
  } finally {
    XMLHttpRequest.prototype.open = nativeOpen;
    if (cleanup) await cleanup;
  }
} });
