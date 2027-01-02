import { escapeHtml } from './utils.js';
import { DEFAULT_KOS_NAME } from './general-settings.js';

export function shellHeader({ tab, subtitle, kosName = DEFAULT_KOS_NAME, logo = null }) {
  const kamarTab = tab === 'kamar' ? 'bg-surface-container-highest text-primary' : 'text-on-surface-variant';
  const riwayatTab = tab === 'riwayat' ? 'bg-surface-container-highest text-primary' : 'text-on-surface-variant';
  // Empty/whitespace names fall back to the generic product name; stored names are trimmed.
  const nameText = kosName && String(kosName).trim() ? String(kosName).trim() : DEFAULT_KOS_NAME;
  // The logo is always drawn in a fixed 32×32 box with object-cover, never at the
  // uploaded image's natural dimensions. Without a logo the placeholder tile stays.
  const avatar = logo
    ? `<img src="${escapeHtml(logo)}" alt="Logo kos" class="w-8 h-8 rounded object-cover shrink-0 border border-outline-variant" />`
    : '<div class="w-9 h-9 rounded bg-primary text-on-primary flex items-center justify-center"><span class="material-symbols-outlined text-headline-md" aria-hidden="true">home_work</span></div>';
  return `
    <header class="sticky top-0 z-20 bg-surface border-b border-outline-variant px-page-margin pt-lg pb-md flex flex-col gap-md safe-top">
      <div class="flex items-center justify-between gap-md">
        <div class="flex items-center gap-sm min-w-0">
          ${avatar}
          <div class="min-w-0"><h1 class="font-headline text-headline-md text-on-surface truncate">${escapeHtml(nameText)}</h1><p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(subtitle)}</p></div>
        </div>
        <button type="button" data-action="open-kelola" aria-label="Pengaturan" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest"><span class="material-symbols-outlined" aria-hidden="true">tune</span></button>
      </div>
      <div class="grid grid-cols-2 p-xs rounded bg-surface-container border border-outline-variant gap-xs">
        <button type="button" data-action="go-kamar" class="py-sm px-md rounded-sm font-label text-label-lg transition-colors duration-state-change ease-state-change ${kamarTab}">Kamar</button>
        <button type="button" data-action="go-riwayat" class="py-sm px-md rounded-sm font-label text-label-lg transition-colors duration-state-change ease-state-change ${riwayatTab}">Riwayat</button>
      </div>
    </header>`;
}
