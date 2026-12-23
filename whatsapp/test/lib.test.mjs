import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digits, isPersonalChat, mediaPlaceholder, projectIdFrom, retryDelayMs, sameSecret, startProblem, typingDelayMs } from '../lib.mjs';

test('only personal chats are relayed', () => {
  assert.equal(isPersonalChat('919876543210@c.us'), true);
  assert.equal(isPersonalChat('12345678@lid'), true);
  assert.equal(isPersonalChat('1203630@g.us'), false);
  assert.equal(isPersonalChat('status@broadcast'), false);
  assert.equal(isPersonalChat('1203@newsletter'), false);
  assert.equal(isPersonalChat(''), false);
});

test('project ids are digits only (they name folders)', () => {
  assert.equal(projectIdFrom('3'), '3');
  assert.equal(projectIdFrom('../etc'), null);
  assert.equal(projectIdFrom('3a'), null);
});

test('typing pause looks human and is capped', () => {
  assert.equal(typingDelayMs('hi'), 1050);
  assert.equal(typingDelayMs('x'.repeat(1000)), 4000);
});

test('a linked number is tried again, slower each time, and never stops', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 500].map((n) => retryDelayMs(n) / 1000), [15, 30, 60, 120, 240, 300, 300]);
});

test('network trouble is explained in plain words', () => {
  for (const e of ["Couldn't load version 2.3 from the archive", 'net::ERR_INTERNET_DISCONNECTED at https://web', 'timed out'])
    assert.equal(startProblem(new Error(e)), "WhatsApp can't be reached right now.");
  assert.match(startProblem(new Error('Failed to launch the browser')), /Failed to launch/);
});

test('secrets compare exactly', () => {
  assert.equal(sameSecret('abc', 'abc'), true);
  assert.equal(sameSecret('abc', 'abd'), false);
  assert.equal(sameSecret('', ''), false);
  assert.equal(sameSecret(undefined, 'abc'), false);
});

test('helpers', () => {
  assert.equal(digits('+91 98765-43210'), '919876543210');
  assert.match(mediaPlaceholder('image'), /a photo/);
});
