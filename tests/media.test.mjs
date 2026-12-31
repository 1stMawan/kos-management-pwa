// Flow gate for the proof-photo data URL guard (R6): canvas output is validated
// before it can be stored. Runs node without a browser by stubbing the tiny DOM
// surface js/media.js touches (document.createElement('canvas'), Image, URL).
import test from 'node:test';
import assert from 'node:assert/strict';

import { prepareProofImages, validateProofDataUrl } from '../js/media.js';

async function withFakeCanvas(dataUrl, fn) {
  const prev = {
    document: globalThis.document,
    Image: globalThis.Image,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => dataUrl,
      };
    },
  };
  globalThis.Image = class {
    set src(value) {
      this.width = 200;
      this.height = 100;
      queueMicrotask(() => this.onload?.());
    }
  };
  URL.createObjectURL = () => 'blob:fake';
  URL.revokeObjectURL = () => {};
  try {
    return await fn();
  } finally {
    globalThis.document = prev.document;
    globalThis.Image = prev.Image;
    URL.createObjectURL = prev.createObjectURL;
    URL.revokeObjectURL = prev.revokeObjectURL;
  }
}

test('validateProofDataUrl accepts an image data URL and rejects empty or non-image values', () => {
  assert.equal(
    validateProofDataUrl('data:image/jpeg;base64,AAAA'),
    'data:image/jpeg;base64,AAAA',
  );
  for (const bad of ['', 'data:,', 'data:text/plain;base64,AA', 'blob:x', null, undefined, 0, {}]) {
    assert.throws(
      () => validateProofDataUrl(bad),
      (err) => {
        assert.match(err.message, /Gagal memproses foto/);
        assert.doesNotMatch(err.message, /undefined|object/);
        return true;
      },
      `expected ${String(bad)} to be rejected`,
    );
  }
});

test('prepareProofImages returns thumb and full data URLs when the canvas produces them', async () => {
  await withFakeCanvas('data:image/jpeg;base64,OK', async () => {
    const out = await prepareProofImages({ type: 'image/jpeg', size: 1024 });
    assert.deepEqual(out, {
      thumb: 'data:image/jpeg;base64,OK',
      full: 'data:image/jpeg;base64,OK',
    });
  });
});

test('prepareProofImages throws an Indonesian error instead of storing an empty canvas image', async () => {
  for (const bad of ['', 'data:,']) {
    await withFakeCanvas(bad, async () => {
      await assert.rejects(
        () => prepareProofImages({ type: 'image/png', size: 1024 }),
        /Gagal memproses foto/,
        `expected canvas result ${JSON.stringify(bad)} to be rejected`,
      );
    });
  }
});
