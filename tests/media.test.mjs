// Flow gate for the proof-photo and logo data URL guards: canvas output is validated
// before it can be stored. Runs node without a browser by stubbing the tiny DOM
// surface js/media.js touches (document.createElement('canvas'), Image, URL).
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LOGO_MAX_BYTES,
  LOGO_MAX_DIMENSION,
  prepareLogoImage,
  prepareProofImages,
  validateProofDataUrl,
} from '../js/media.js';

function withFakeCanvas(toDataURL, fn, { width = 200, height = 100 } = {}) {
  const prev = {
    document: globalThis.document,
    Image: globalThis.Image,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  const canvases = [];
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toDataURL(type, quality) {
          canvas.lastType = type;
          canvas.lastQuality = quality;
          return typeof toDataURL === 'function' ? toDataURL(type, quality, canvas) : toDataURL;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  globalThis.Image = class {
    set src(value) {
      this.width = width;
      this.height = height;
      queueMicrotask(() => this.onload?.());
    }
  };
  URL.createObjectURL = () => 'blob:fake';
  URL.revokeObjectURL = () => {};
  return (async () => {
    try {
      return await fn(canvases);
    } finally {
      globalThis.document = prev.document;
      globalThis.Image = prev.Image;
      URL.createObjectURL = prev.createObjectURL;
      URL.revokeObjectURL = prev.revokeObjectURL;
    }
  })();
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

test('logo limits are 512 px and 5 MB', () => {
  assert.equal(LOGO_MAX_DIMENSION, 512);
  assert.equal(LOGO_MAX_BYTES, 5 * 1024 * 1024);
});

test('prepareLogoImage re-encodes a JPEG source as a JPEG data URL at quality 0.85', async () => {
  await withFakeCanvas('data:image/jpeg;base64,LOGO', async (canvases) => {
    const out = await prepareLogoImage({ type: 'image/jpeg', size: 1024 });
    assert.equal(out, 'data:image/jpeg;base64,LOGO');
    const canvas = canvases[0];
    assert.equal(canvas.lastType, 'image/jpeg');
    assert.equal(canvas.lastQuality, 0.85);
    assert.equal(canvas.width, 200);
    assert.equal(canvas.height, 100);
  });
});

test('prepareLogoImage keeps transparency by outputting PNG for PNG, WebP and GIF sources', async () => {
  for (const type of ['image/png', 'image/webp', 'image/gif']) {
    await withFakeCanvas(
      (mime) => (mime === 'image/png' ? 'data:image/png;base64,LOGO' : 'data:image/jpeg;base64,WRONG'),
      async (canvases) => {
        const out = await prepareLogoImage({ type, size: 1024 });
        assert.equal(out, 'data:image/png;base64,LOGO', `${type} should be re-encoded as PNG`);
        assert.equal(canvases[0].lastType, 'image/png', `${type} should ask the canvas for PNG`);
      },
    );
  }
});

test('prepareLogoImage scales a large logo so both canvas axes stay within 512 px', async () => {
  await withFakeCanvas('data:image/jpeg;base64,LOGO', async (canvases) => {
    const out = await prepareLogoImage({ type: 'image/jpeg', size: 1024 });
    assert.ok(out.startsWith('data:image/'));
    assert.equal(canvases[0].width, 512);
    assert.equal(canvases[0].height, 256);
  }, { width: 2000, height: 1000 });

  await withFakeCanvas('data:image/png;base64,LOGO', async (canvases) => {
    await prepareLogoImage({ type: 'image/png', size: 1024 });
    assert.equal(canvases[0].width, 256);
    assert.equal(canvases[0].height, 512);
  }, { width: 1000, height: 2000 });

  await withFakeCanvas('data:image/jpeg;base64,LOGO', async (canvases) => {
    await prepareLogoImage({ type: 'image/jpeg', size: 1024 });
    assert.equal(canvases[0].width, 100);
    assert.equal(canvases[0].height, 50);
  }, { width: 100, height: 50 });
});

test('prepareLogoImage rejects non-image files and files over 5 MB with the exact Indonesian messages', async () => {
  for (const bad of [null, undefined, {}, { size: 10 }, { type: 'text/plain', size: 10 }]) {
    await assert.rejects(
      () => prepareLogoImage(bad),
      { message: 'Logo harus berupa gambar (JPG/PNG)' },
      `expected ${String(bad)} to be rejected`,
    );
  }
  await assert.rejects(
    () => prepareLogoImage({ type: 'image/png', size: LOGO_MAX_BYTES + 1 }),
    { message: 'Ukuran logo maksimal 5 MB' },
  );
});

test('prepareLogoImage throws the logo error when the canvas produces an empty result', async () => {
  for (const bad of ['', 'data:,', 'data:text/plain;base64,AA']) {
    await withFakeCanvas(bad, async () => {
      await assert.rejects(
        () => prepareLogoImage({ type: 'image/png', size: 1024 }),
        { message: 'Gagal memproses logo — hasil gambar kosong, coba gambar lain' },
        `expected canvas result ${JSON.stringify(bad)} to be rejected`,
      );
    });
  }
});