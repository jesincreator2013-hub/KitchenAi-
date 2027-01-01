import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  TURNSTILE_FAILED_MESSAGE,
  resetTurnstileWarningForTest,
  verifyTurnstileToken,
} from '../../server/turnstile.ts';

describe('verifyTurnstileToken', () => {
  it('skips verification gracefully when TURNSTILE_SECRET_KEY is missing', async () => {
    resetTurnstileWarningForTest();
    const res = await verifyTurnstileToken({
      token: '',
      secretKey: '',
    });
    assert.deepEqual(res, {ok: true, skipped: true});
  });

  it('rejects missing token when secret key is configured', async () => {
    const res = await verifyTurnstileToken({
      token: '   ',
      secretKey: '0x4AAAAAA_valid_test_secret_key',
    });
    assert.equal(res.ok, false);
    assert.equal(res.skipped, false);
    assert.equal(res.message, TURNSTILE_FAILED_MESSAGE);
  });

  it('accepts valid token when Cloudflare siteverify succeeds', async () => {
    let capturedBody = '';
    const mockFetch = (async (_url: unknown, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({success: true}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }) as typeof fetch;

    const res = await verifyTurnstileToken({
      token: 'cf-turnstile-token-123',
      remoteIp: '203.0.113.10',
      secretKey: '0x4AAAAAA_valid_test_secret_key',
      fetchImpl: mockFetch,
    });

    assert.deepEqual(res, {ok: true, skipped: false});
    const parsed = JSON.parse(capturedBody) as Record<string, string>;
    assert.equal(parsed.secret, '0x4AAAAAA_valid_test_secret_key');
    assert.equal(parsed.response, 'cf-turnstile-token-123');
    assert.equal(parsed.remoteip, '203.0.113.10');
  });

  it('rejects token when Cloudflare siteverify returns success: false', async () => {
    const mockFetch = (async () => {
      return new Response(JSON.stringify({success: false, 'error-codes': ['invalid-input-response']}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }) as typeof fetch;

    const res = await verifyTurnstileToken({
      token: 'bad-token',
      secretKey: '0x4AAAAAA_valid_test_secret_key',
      fetchImpl: mockFetch,
    });

    assert.equal(res.ok, false);
    assert.equal(res.skipped, false);
    assert.equal(res.message, TURNSTILE_FAILED_MESSAGE);
  });

  it('rejects safely when siteverify throws a network error', async () => {
    const mockFetch = (async () => {
      throw new Error('network timeout');
    }) as typeof fetch;

    const res = await verifyTurnstileToken({
      token: 'some-token',
      secretKey: '0x4AAAAAA_valid_test_secret_key',
      fetchImpl: mockFetch,
    });

    assert.equal(res.ok, false);
    assert.equal(res.skipped, false);
    assert.equal(res.message, TURNSTILE_FAILED_MESSAGE);
  });
});
