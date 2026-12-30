/**
 * Resize payment proof photos before storing in IndexedDB (base64 JPEG).
 */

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

function canvasToJpeg(img, maxWidth, quality) {
  const scale = Math.min(1, maxWidth / img.width);
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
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
