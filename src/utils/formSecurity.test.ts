import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBotProtection,
  checkSlidingWindowRateLimit,
  isValidEmail,
  isValidEmailOrPhone,
  isValidHttpUrl,
  isValidNonNegativePriceNumber,
  isValidNonNegativePriceText,
  isValidPhone,
  toSafeErrorMessage,
} from './formSecurity.ts';

test('isValidHttpUrl allows only http:// and https:// URLs', () => {
  assert.equal(isValidHttpUrl(''), true);
  assert.equal(isValidHttpUrl('', false), false);
  assert.equal(isValidHttpUrl('https://example.com/photo.jpg'), true);
  assert.equal(isValidHttpUrl('http://example.com/path?a=1'), true);
  assert.equal(isValidHttpUrl('javascript:alert(1)'), false);
  assert.equal(isValidHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isValidHttpUrl('//evil.example.com/x.png'), false);
  assert.equal(isValidHttpUrl('/relative/path.jpg'), false);
  assert.equal(isValidHttpUrl('not a url'), false);
});

test('isValidEmail and isValidPhone validate format strictly', () => {
  assert.equal(isValidEmail('chef@example.com'), true);
  assert.equal(isValidEmail('bad-email'), false);
  assert.equal(isValidEmail('a@b'), false);

  assert.equal(isValidPhone('+94 77 123 4567'), true);
  assert.equal(isValidPhone('0771234567'), true);
  assert.equal(isValidPhone('123'), false);
  assert.equal(isValidPhone('abc-def-ghij'), false);
  assert.equal(isValidPhone('', true), true);
  assert.equal(isValidPhone('', false), false);

  assert.equal(isValidEmailOrPhone('user@domain.lk'), true);
  assert.equal(isValidEmailOrPhone('+94 71 987 6543'), true);
  assert.equal(isValidEmailOrPhone('hello'), false);
});

test('price validators reject negative prices and invalid input', () => {
  assert.equal(isValidNonNegativePriceNumber(0), true);
  assert.equal(isValidNonNegativePriceNumber(250.5), true);
  assert.equal(isValidNonNegativePriceNumber(-1), false);
  assert.equal(isValidNonNegativePriceNumber(Number.NaN), false);
  assert.equal(isValidNonNegativePriceNumber(''), false);

  assert.equal(isValidNonNegativePriceText(''), true);
  assert.equal(isValidNonNegativePriceText('Rs. 450'), true);
  assert.equal(isValidNonNegativePriceText('$12.50'), true);
  assert.equal(isValidNonNegativePriceText('-25'), false);
  assert.equal(isValidNonNegativePriceText('Rs. -50'), false);
  assert.equal(isValidNonNegativePriceText('(100)'), false);
  assert.equal(isValidNonNegativePriceText('free'), false);
});

test('checkBotProtection blocks honeypot silently and enforces 2s submit timer', () => {
  const filled = checkBotProtection({
    honeypotValue: 'http://spam.example',
    formLoadedAtMs: 1000,
    nowMs: 10_000,
  });
  assert.equal(filled.allowed, false);
  assert.equal(filled.blockedSilently, true);
  assert.equal(filled.message, null);

  const tooFast = checkBotProtection({
    honeypotValue: '',
    formLoadedAtMs: 5000,
    nowMs: 6500,
  });
  assert.equal(tooFast.allowed, false);
  assert.equal(tooFast.blockedSilently, false);
  assert.ok(tooFast.message?.includes('wait'));

  const valid = checkBotProtection({
    honeypotValue: '',
    formLoadedAtMs: 1000,
    nowMs: 3500,
  });
  assert.equal(valid.allowed, true);
  assert.equal(valid.blockedSilently, false);
});

test('checkSlidingWindowRateLimit allows 5 per minute and blocks the 6th', () => {
  const store = new Map<string, number[]>();
  for (let i = 0; i < 5; i++) {
    const res = checkSlidingWindowRateLimit('test:user', {
      nowMs: 10_000 + i * 1000,
      maxRequests: 5,
      windowMs: 60_000,
      store,
    });
    assert.equal(res.allowed, true);
  }

  const blocked = checkSlidingWindowRateLimit('test:user', {
    nowMs: 20_000,
    maxRequests: 5,
    windowMs: 60_000,
    store,
  });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
  assert.ok(blocked.message?.includes('Too many submissions'));

  const afterWindow = checkSlidingWindowRateLimit('test:user', {
    nowMs: 75_000,
    maxRequests: 5,
    windowMs: 60_000,
    store,
  });
  assert.equal(afterWindow.allowed, true);
});

test('toSafeErrorMessage hides raw stack traces and database codes', () => {
  assert.equal(
    toSafeErrorMessage(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed')),
    'Something went wrong. Please try again.'
  );
  assert.equal(
    toSafeErrorMessage(new Error('Error: boom\n    at foo (/app/server.ts:12:3)')),
    'Something went wrong. Please try again.'
  );
  assert.equal(
    toSafeErrorMessage(new Error('FirebaseError: Missing or insufficient permissions.')),
    'You do not have permission to perform this action.'
  );
  assert.equal(
    toSafeErrorMessage(new Error(JSON.stringify({ error: 'permission-denied' }))),
    'You do not have permission to perform this action.'
  );
  assert.equal(
    toSafeErrorMessage(new Error('Please enter a valid email address.')),
    'Please enter a valid email address.'
  );
});
