import { getAllRooms } from './db.js';
import { formatRupiah, escapeHtml } from './utils.js';
import { isRoomVacant } from './room-model.js';

const inputCls =
  'w-full px-md py-md rounded bg-surface-container-low text-on-surface border border-outline-variant font-body text-body-md focus:border-primary';

export async function renderSetup(appEl) {
  const rooms = await getAllRooms();
  const filled = rooms.filter((r) => !isRoomVacant(r)).length;
  const list = rooms
    .map(
      (r) => `
    <div class="flex items-center justify-between gap-md p-md rounded bg-surface-container border border-outline-variant">
      <span class="font-mono text-primary">${r.code}</span>
      <span class="flex-1 font-body text-body-sm text-on-surface-variant truncate">${
        isRoomVacant(r) ? 'Kosong' : escapeHtml(r.tenantName)
      }</span>
      <span class="font-mono text-mono-sm tabular-nums">${formatRupiah(r.rent)}</span>
      <button type="button" data-action="open-edit" data-code="${r.code}" class="px-sm py-xs rounded border border-outline-variant font-label text-label-sm">Edit</button>
    </div>`,
    )
    .join('');

  appEl.innerHTML = `
  <div class="min-h-screen w-full max-w-md md:max-w-2xl lg:max-w-3xl mx-auto flex flex-col bg-surface pb-2xl">
    <header class="px-page-margin pt-lg pb-md safe-top border-b border-outline-variant">
      <div class="flex items-center gap-sm mb-md">
        <div class="w-9 h-9 rounded bg-primary text-on-primary flex items-center justify-center"><span class="material-symbols-outlined" aria-hidden="true">home_work</span></div>
        <div>
          <h1 class="font-headline text-headline-md">Setup Dahlia Kost</h1>
          <p class="font-body text-body-sm text-on-surface-variant">10 kamar siap diisi — tanpa data demo</p>
        </div>
      </div>
    </header>
    <main class="flex-1 px-page-margin pt-lg flex flex-col gap-lg">
      <article class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-md">
        <p class="font-body text-body-md">Mulai dengan mengatur <strong>tarif</strong> dan <strong>tanggal jatuh tempo</strong> tiap kamar. Isi nama penghuni nanti — kamar kosong tetap boleh.</p>
        <p class="font-body text-body-sm text-on-surface-variant">Penghuni terisi: <span class="text-primary font-mono">${filled}/10</span></p>
        <button type="button" data-action="complete-setup" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Lanjut ke dashboard</button>
        <p class="font-body text-body-sm text-on-surface-variant">Setelah ini bisa edit tiap kamar kapan saja lewat ikon pengaturan.</p>
      </article>
      <section class="flex flex-col gap-sm">
        <h2 class="font-title text-title-md">Daftar kamar</h2>
        ${list}
      </section>
    </main>
  </div>`;
}
