import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_CHAIN_MAX_WAIT_MS,
  AI_PROVIDER_TIMEOUT_MS,
  FAST_LOOKUP_TIMEOUT_MS,
  TIMEOUT_USER_MESSAGE,
  isAbortError,
  isTimeoutError,
  safeFetch,
  safeFetchFastJson,
} from './safeFetch';

test('timeout constants match 5s / 25s / 35s contract', () => {
  assert.equal(FAST_LOOKUP_TIMEOUT_MS, 5000);
  assert.equal(AI_PROVIDER_TIMEOUT_MS, 25000);
  assert.equal(AI_CHAIN_MAX_WAIT_MS, 35000);
});

test('isAbortError and isTimeoutError classify errors reliably', () => {
  const abortErr = new Error('The operation was aborted.');
  abortErr.name = 'AbortError';
  assert.equal(isAbortError(abortErr), true);
  assert.equal(isTimeoutError(abortErr), false);

  const timeoutErr = new Error(TIMEOUT_USER_MESSAGE);
  timeoutErr.name = 'TimeoutError';
  assert.equal(isTimeoutError(timeoutErr), true);
  assert.equal(isTimeoutError(new Error('504 Gateway Timeout')), true);
});

test('safeFetch reports external abort distinctly from timeout and returns cleanly without throwing', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    })) as typeof fetch;

  try {
    const ext = new AbortController();
    setTimeout(() => ext.abort(), 25);
    const res = await safeFetch('https://example.com/test', {signal: ext.signal, timeoutMs: 5000});
    assert.equal(res.ok, false);
    assert.equal(res.aborted, true);
    assert.equal(res.timedOut, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('safeFetchFastJson returns null cleanly on timeout without throwing AbortError', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    })) as typeof fetch;

  try {
    const res = await safeFetchFastJson('https://example.com/slow', {timeoutMs: 100});
    assert.equal(res, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('safeFetch sets timedOut and TIMEOUT_USER_MESSAGE when request exceeds deadline', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    })) as typeof fetch;

  try {
    const res = await safeFetch('https://example.com/hang', {timeoutMs: 100});
    assert.equal(res.ok, false);
    assert.equal(res.aborted, false);
    assert.equal(res.timedOut, true);
    assert.equal(res.error, TIMEOUT_USER_MESSAGE);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
