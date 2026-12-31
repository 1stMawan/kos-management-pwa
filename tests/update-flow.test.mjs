// Flow gate for the "new version available" banner (js/update-flow.js).
// No DOM: the banner element itself is exercised in a real browser (see PR notes);
// these tests pin the rules that keep an open sheet / half-typed form safe.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createUpdateFlow,
  UPDATE_AVAILABLE_TEXT,
  UPDATE_RELOAD_LABEL,
} from '../js/update-flow.js';

test('a new service worker offers the banner and never reloads on its own', () => {
  let reloads = 0;
  const flow = createUpdateFlow({ hadController: true, reload: () => { reloads++; } });
  assert.equal(flow.offerOnControllerChange(), true);
  assert.equal(flow.offered, true);
  assert.equal(flow.reloading, false);
  assert.equal(reloads, 0);
  assert.equal(UPDATE_AVAILABLE_TEXT, 'Versi baru tersedia');
  assert.equal(UPDATE_RELOAD_LABEL, 'Muat ulang');
});

test('the first service worker install is not an update and shows no banner', () => {
  let reloads = 0;
  const flow = createUpdateFlow({ hadController: false, reload: () => { reloads++; } });
  assert.equal(flow.offerOnControllerChange(), false);
  assert.equal(flow.offered, false);
  assert.equal(flow.confirmReload(), false);
  assert.equal(reloads, 0);
});

test('repeated controllerchange events offer the banner once', () => {
  const flow = createUpdateFlow({ hadController: true });
  assert.equal(flow.offerOnControllerChange(), true);
  assert.equal(flow.offerOnControllerChange(), false);
  assert.equal(flow.offerOnControllerChange(), false);
});

test('the reload runs only when the user taps the banner button, exactly once', () => {
  let reloads = 0;
  const flow = createUpdateFlow({ hadController: true, reload: () => { reloads++; } });
  assert.equal(flow.confirmReload(), false); // nothing offered yet -> no reload
  assert.equal(reloads, 0);
  flow.offerOnControllerChange();
  assert.equal(reloads, 0);
  assert.equal(flow.confirmReload(), true);
  assert.equal(reloads, 1);
  assert.equal(flow.reloading, true);
  assert.equal(flow.confirmReload(), false); // a double tap cannot reload twice
  assert.equal(reloads, 1);
  // A late controllerchange after the confirmed reload must not offer again.
  assert.equal(flow.offerOnControllerChange(), false);
});
