/**
 * Resize payment proof photos before storing in IndexedDB (base64 JPEG) and
 * downscale the kos logo (≤ 512 px on its longest side) before it is stored.
 */

export const LOGO_MAX_DIMENSION = 512;
export const LOGO_MAX_BYTES = 5 * 1024 * 1024;

/** Source types whose transparency must survive the logo downscale (PNG output). */
const LOGO_TRANSPARENT_TYPES = new Set(['image/png', 'image/webp', 'image/gif']);

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Gagal membaca gambar'));
    };
    img.src = url;
  });
}

const EMPTY_DATA_URL = 'data:,';

function isImageDataUrl(value) {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value !== EMPTY_DATA_URL &&
    value.startsWith('data:image/')
  );
}

/**
 * Guard for canvas.toDataURL output: an empty result ('', 'data:,') or a non-image
 * data URL must never be stored as proof. Throws a user-facing Indonesian error.
 * @param {unknown} value
 * @returns {string} the validated data URL
 */
export function validateProofDataUrl(value) {
  if (!isImageDataUrl(value)) {
    throw new Error('Gagal memproses foto — hasil gambar kosong, coba foto lain');
  }
  return value;
}

function drawOnCanvas(img, w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

function canvasToJpeg(img, maxWidth, quality) {
  const scale = Math.min(1, maxWidth / img.width);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  return validateProofDataUrl(drawOnCanvas(img, w, h).toDataURL('image/jpeg', quality));
}

/** @returns {{ thumb: string, full: string }} */
export async function prepareProofImages(file) {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('File harus berupa foto (JPG/PNG)');
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error('Ukuran foto maksimal 12 MB');
  }
  const img = await loadImageFromFile(file);
  return {
    thumb: canvasToJpeg(img, 160, 0.72),
    full: canvasToJpeg(img, 960, 0.82),
  };
}

/**
 * Resize an uploaded logo to a data URL no larger than LOGO_MAX_DIMENSION on either
 * axis. PNG/WebP/GIF sources are re-encoded as PNG so transparency survives; every
 * other image type becomes JPEG at quality 0.85.
 * @param {File|{ type: string, size: number }} file
 * @returns {Promise<string>} `data:image/...` URL ready for `saveKosLogo()`
 */
export async function prepareLogoImage(file) {
  if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) {
    throw new Error('Logo harus berupa gambar (JPG/PNG)');
  }
  if (file.size > LOGO_MAX_BYTES) {
    throw new Error('Ukuran logo maksimal 5 MB');
  }
  const img = await loadImageFromFile(file);
  const scale = Math.min(1, LOGO_MAX_DIMENSION / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = drawOnCanvas(img, w, h);
  const dataUrl = LOGO_TRANSPARENT_TYPES.has(file.type)
    ? canvas.toDataURL('image/png')
    : canvas.toDataURL('image/jpeg', 0.85);
  if (!isImageDataUrl(dataUrl)) {
    throw new Error('Gagal memproses logo — hasil gambar kosong, coba gambar lain');
  }
  return dataUrl;
}
