import { escapeHtml } from './utils.js';

export function shellHeader({ tab, subtitle }) {
  const kamarTab = tab === 'kamar' ? 'bg-surface-container-highest text-primary' : 'text-on-surface-variant';
  const riwayatTab = tab === 'riwayat' ? 'bg-surface-container-highest text-primary' : 'text-on-surface-variant';
  return `
    <header class="sticky top-0 z-20 bg-surface border-b border-outline-variant px-page-margin pt-lg pb-md flex flex-col gap-md safe-top">
      <div class="flex items-center justify-between gap-md">
        <div class="flex items-center gap-sm">
          <div class="w-9 h-9 rounded bg-primary text-on-primary flex items-center justify-center"><span class="material-symbols-outlined text-headline-md" aria-hidden="true">home_work</span></div>
          <div><h1 class="font-headline text-headline-md text-on-surface">Dahlia Kost</h1><p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(subtitle)}</p></div>
        </div>
        <button type="button" data-action="open-kelola" aria-label="Pengaturan" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest"><span class="material-symbols-outlined" aria-hidden="true">tune</span></button>
      </div>
      <div class="grid grid-cols-2 p-xs rounded bg-surface-container border border-outline-variant gap-xs">
        <button type="button" data-action="go-kamar" class="py-sm px-md rounded-sm font-label text-label-lg transition-colors duration-state-change ease-state-change ${kamarTab}">Kamar</button>
        <button type="button" data-action="go-riwayat" class="py-sm px-md rounded-sm font-label text-label-lg transition-colors duration-state-change ease-state-change ${riwayatTab}">Riwayat</button>
      </div>
    </header>`;
}
