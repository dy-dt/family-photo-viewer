import test from 'node:test';
import assert from 'node:assert/strict';
import { Auth, COOKIE } from '../server/auth.js';

test('five wrong PINs lock that address out for five minutes', () => {
  let now = 1000;
  const auth = new Auth({ pin: '123456', now: () => now });
  for (let left = 4; left >= 1; left -= 1) assert.deepEqual(auth.login('000000', 'x'), { wrong: true, left });
  assert.equal(auth.login('000000', 'x').lockedSeconds, 300);
  assert.ok(auth.login('123456', 'x').lockedSeconds, 'even the right PIN waits');
  assert.ok(auth.login('123456', 'y').token, 'other addresses are unaffected');
  now += 299_999;
  assert.ok(auth.login('123456', 'x').lockedSeconds);
  now += 1;
  assert.ok(auth.login('123456', 'x').token);
});

test('a correct PIN clears earlier mistakes', () => {
  const auth = new Auth({ pin: '123456' });
  for (let i = 0; i < 4; i += 1) auth.login('1', 'x');
  auth.login('123456', 'x');
  assert.equal(auth.login('1', 'x').left, 4);
});

test('sessions survive a restart, are stored only as hashes, and cannot be guessed', () => {
  let saved;
  const { token } = new Auth({ pin: '123456', save: (s) => { saved = s; } }).login('123456', 'x');
  assert.equal(JSON.stringify(saved).includes(token), false);
  const auth = new Auth({ pin: '123456', sessions: saved });
  const ask = (cookie) => auth.isAdmin({ headers: { cookie } });
  assert.ok(ask(`other=1; ${COOKIE}=${token}`));
  for (const bad of [undefined, '', `${COOKIE}=`, `${COOKIE}=${saved[0]}`, `${COOKIE}=nope`]) assert.equal(ask(bad), false);
});
