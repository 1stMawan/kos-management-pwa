import test from 'node:test';
import assert from 'node:assert/strict';

import { readShellStatus, shellStatusLabel, STATUS_CACHE, STATUS_KEY } from '../js/sw-status.js';

test('shellStatusLabel reports a completed shell with counts', () => {
  const label = shellStatusLabel({ ok: true, cache: 'kosku-cache-v25', total: 25, cached: 25, failed: [] });
  assert.match(label, /Shell offline siap/);
  assert.match(label, /25\/25/);
  assert.match(label, /kosku-cache-v25/);
});

test('shellStatusLabel names the entries that failed to cache', () => {
  const label = shellStatusLabel({
    ok: false,
    cache: 'kosku-cache-v25',
    total: 25,
    cached: 23,
    failed: ['./css/app.css', './js/render.js'],
  });
  assert.match(label, /Shell offline gagal/);
  assert.match(label, /23\/25/);
  assert.match(label, /css\/app\.css/);
  assert.match(label, /js\/render\.js/);
});

test('shellStatusLabel handles a missing status without throwing', () => {
  assert.equal(shellStatusLabel(null), 'Status shell offline belum tercatat.');
});

test('readShellStatus returns null when the Cache API is unavailable', async () => {
  assert.equal(typeof globalThis.caches, 'undefined');
  assert.equal(await readShellStatus(), null);
  assert.equal(STATUS_CACHE, 'kosku-sw-status');
  assert.equal(STATUS_KEY, './sw-status.json');
});
