import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digits, isPersonalChat, mediaPlaceholder, projectIdFrom, sameSecret, typingDelayMs } from '../lib.mjs';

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
