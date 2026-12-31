// Storage visibility helpers (js/storage-info.js): works with the Storage API and
// stays graceful when it is missing, partial, or rejects.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PERSIST_DENIED_TEXT,
  PERSIST_GRANTED_TEXT,
  formatStorageBytes,
  readStorageInfo,
  requestPersistentStorage,
  storagePersistLabel,
  storageUsageLabel,
} from '../js/storage-info.js';

test('no Storage API (or empty one): neutral info, no labels, no throw', async () => {
  for (const nav of [{}, { storage: null }, { storage: {} }]) {
    const info = await readStorageInfo(nav);
    assert.equal(info.supported, Boolean(nav.storage));
    assert.equal(info.persisted, null);
    assert.equal(info.usage, null);
    assert.equal(info.quota, null);
    assert.equal(storageUsageLabel(info), null);
    assert.equal(storagePersistLabel(info), null);
    assert.equal(await requestPersistentStorage(nav), false);
  }
});

test('granted persistence and an estimate become Indonesian labels', async () => {
  const quota = 2 * 1024 ** 3;
  const nav = {
    storage: {
      persisted: async () => true,
      estimate: async () => ({ usage: 12345, quota }),
      persist: async () => true,
    },
  };
  const info = await readStorageInfo(nav);
  assert.deepEqual(info, { supported: true, persisted: true, usage: 12345, quota });
  assert.equal(storageUsageLabel(info), `${formatStorageBytes(12345)} dari 2,0 GB`);
  assert.equal(storagePersistLabel(info), PERSIST_GRANTED_TEXT);
  assert.equal(await requestPersistentStorage(nav), true);
});

test('denied persistence and usage without a quota stay readable', async () => {
  const nav = { storage: { persisted: async () => false, estimate: async () => ({ usage: 512 }) } };
  const info = await readStorageInfo(nav);
  assert.equal(info.persisted, false);
  assert.equal(info.usage, 512);
  assert.equal(info.quota, null);
  assert.equal(storagePersistLabel(info), PERSIST_DENIED_TEXT);
  assert.equal(storageUsageLabel(info), formatStorageBytes(512));
});

test('rejecting Storage API calls leave neutral values instead of throwing', async () => {
  const nav = {
    storage: {
      persisted: async () => {
        throw new Error('nope');
      },
      estimate: async () => {
        throw new Error('nope');
      },
      persist: async () => {
        throw new Error('nope');
      },
    },
  };
  const info = await readStorageInfo(nav);
  assert.deepEqual(info, { supported: true, persisted: null, usage: null, quota: null });
  assert.equal(storageUsageLabel(info), null);
  assert.equal(storagePersistLabel(info), null);
  assert.equal(await requestPersistentStorage(nav), false);
});
