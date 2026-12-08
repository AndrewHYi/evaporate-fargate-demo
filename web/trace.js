import { PART_COUNT } from '../fixture.js';

// Only publish known protocol fields. Error bodies can contain request details.
const codes = new Set(['AccessDenied', 'AuthorizationHeaderMalformed', 'BadDigest', 'EntityTooSmall',
  'ExpiredToken', 'InternalError', 'InvalidAccessKeyId', 'InvalidDigest', 'InvalidPart', 'InvalidPartOrder',
  'InvalidRequest', 'InvalidSecurity', 'InvalidToken', 'NoSuchBucket', 'NoSuchUpload', 'OperationAborted',
  'PreconditionFailed', 'RequestExpired', 'RequestTimeTooSkewed', 'RequestTimeout', 'ServiceUnavailable',
  'SignatureDoesNotMatch', 'SlowDown', 'TokenRefreshRequired']);

export function startTrace(demo, scenario, run, rows) {
  const start = performance.now();
  return (action, { task, part, status, code, requestId } = {}) => {
    const row = { run, elapsedMs: Math.round(performance.now() - start), action };
    if (task === 'A' || task === 'B') row.task = task;
    if (Number.isInteger(part) && part >= 1 && part <= PART_COUNT) row.part = part;
    if (Number.isInteger(status) && status >= 100 && status <= 599) row.status = status;
    if (typeof requestId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))
      row.requestId = requestId;
    if (code) row.code = codes.has(code) ? code : 'UnrecognizedErrorCode';
    rows.push(row);
    console.info('[upload trace]', { demo, scenario, ...row });
  };
}

export function storageErrorCode(xhr) {
  const xml = new DOMParser().parseFromString(xhr.responseText, 'application/xml');
  return xml.querySelector('Error > Code')?.textContent;
}

export function observeRequest(xhr, trace, action, details, { storage = false } = {}) {
  xhr.addEventListener('loadstart', () => trace(action + ' started', details));
  // Evaporate settles some promises in onreadystatechange. Capture the response first.
  xhr.addEventListener('readystatechange', () => {
    if (xhr.readyState !== 4 || !xhr.status) return;
    trace(action + ' response', { ...details, status: xhr.status,
      task: storage ? details.task : xhr.getResponseHeader('X-Proof-Task'),
      requestId: storage ? undefined : xhr.getResponseHeader('X-Demo-Request-Id'),
      code: storage && xhr.status >= 400 ? storageErrorCode(xhr) : undefined });
  }, true);
  for (const [event, label] of [['error', 'network error'], ['timeout', 'timed out'], ['abort', 'interrupted']]) {
    xhr.addEventListener(event, () => trace(action + ' ' + label, details));
  }
}
