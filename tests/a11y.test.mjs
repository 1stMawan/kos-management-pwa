// Accessibility / iPhone-ergonomics guard for the rendered markup (no DOM needed:
// the render modules return HTML strings, and IndexedDB runs over fake-indexeddb).
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { clearAllData, getRoom, putRoom } from '../js/db.js';
import { completeSetupWizard, ensureSeeded } from '../js/seed.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import {
  renderDashboard,
  renderHistory,
  renderDetail,
  renderEdit,
  renderKelola,
  renderOverlay,
} from '../js/render.js';
import { renderSetup } from '../js/render-setup.js';

const appEl = () => ({ innerHTML: '' });
const ICON_ONLY_BUTTON = /<button\b[^>]*>\s*<span class="material-symbols-outlined[^"]*"[^>]*>[a-z_]+<\/span>\s*<\/button>/g;

/** Every icon-only button must carry an aria-label and hide its ligature text. */
function assertIconOnlyButtonsLabelled(html, where) {
  const buttons = [...html.matchAll(ICON_ONLY_BUTTON)].map((m) => m[0]);
  for (const button of buttons) {
    assert.match(button, /aria-label="[^"]+"/, `${where}: icon-only button without aria-label: ${button}`);
    assert.match(button, /aria-hidden="true"/, `${where}: icon must be aria-hidden: ${button}`);
  }
  return buttons;
}

/** 44px hit target (w-11/h-11 = 2.75rem, or min-h-[44px]). */
function assertTouchTarget(html, selectorRe, where) {
  const tags = [...html.matchAll(selectorRe)].map((m) => m[0]);
  assert.ok(tags.length > 0, `${where}: no element matched ${selectorRe}`);
  for (const tag of tags) {
    assert.match(tag, /(w-11 h-11|min-h-\[44px\])/, `${where}: hit target under 44px: ${tag}`);
  }
  return tags;
}

async function occupyK01() {
  const room = await getRoom('K01');
  const fd = new FormData();
  fd.set('tenantName', 'Siti Rahmawati');
  fd.set('phone', '081234567890');
  fd.set('rent', '1500000');
  fd.set('dueDay', '5');
  fd.set('amenities', 'AC • KM dalam');
  await putRoom(normalizeRoomOnSave(room, fd));
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
});

test('dashboard: settings + filter chips are 44px targets, icon-only buttons labelled', async () => {
  await occupyK01();
  await completeSetupWizard();
  const el = appEl();
  await renderDashboard(el, { filter: 'all' });

  const settings = assertTouchTarget(el.innerHTML, /<button\b[^>]*data-action="open-kelola"[^>]*>.*?<\/button>/g, 'dashboard');
  assert.match(settings[0], /aria-label="Pengaturan"/);
  assertTouchTarget(el.innerHTML, /<button\b[^>]*data-action="set-filter"[^>]*>/g, 'dashboard filter chips');
  const iconButtons = assertIconOnlyButtonsLabelled(el.innerHTML, 'dashboard');
  assert.equal(iconButtons.length, 1); // header settings (tune) button
});

test('history: month chips and prev/next arrows are 44px targets with labels', async () => {
  await occupyK01();
  await completeSetupWizard();
  const el = appEl();
  await renderHistory(el, {});

  const prevNext = assertTouchTarget(el.innerHTML, /<button\b[^>]*data-action="history-(?:prev|next)"[^>]*>/g, 'history');
  assert.equal(prevNext.length, 2);
  for (const b of prevNext) assert.match(b, /aria-label="Bulan (?:sebelumnya|berikutnya)"/);
  const chips = assertTouchTarget(el.innerHTML, /<button\b[^>]*data-action="set-history-period"[^>]*>/g, 'history month chips');
  assert.equal(chips.length, 6);
  assertIconOnlyButtonsLabelled(el.innerHTML, 'history');
});

test('detail / edit / kelola / setup: back buttons are labelled 44px targets', async () => {
  await occupyK01();
  await completeSetupWizard();

  for (const [name, build] of [
    ['detail-vacant', async (el) => renderDetail(el, 'K02')],
    ['detail-occupied', async (el) => renderDetail(el, 'K01')],
    ['edit', async (el) => renderEdit(el, 'K01')],
    ['kelola', async (el) => renderKelola(el)],
    ['setup', async (el) => renderSetup(el)],
  ]) {
    const el = appEl();
    await build(el);
    if (name === 'setup') continue; // setup has no back button
    const backs = assertTouchTarget(el.innerHTML, /<button\b[^>]*aria-label="Kembali"[^>]*>/g, name);
    assert.equal(backs.length, 1, `${name}: expected exactly one back button`);
    assertIconOnlyButtonsLabelled(el.innerHTML, name);
  }
});

test('edit form and setup form inputs do not suppress the focus ring', async () => {
  await occupyK01();
  await completeSetupWizard();
  const edit = appEl();
  await renderEdit(edit, 'K01');
  assert.doesNotMatch(edit.innerHTML, /focus:outline-none/);
  assert.match(edit.innerHTML, /focus:border-primary/);

  const setup = appEl();
  await renderSetup(setup);
  assert.doesNotMatch(setup.innerHTML, /focus:outline-none/);

  for (const file of ['js/render.js', 'js/render-setup.js']) {
    const src = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /focus:outline-none/, `${file} still suppresses the focus outline`);
  }
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(index, /:focus-visible\s*\{[^}]*outline:\s*2px solid/, 'index.html has no visible :focus-visible ring');
});

test('all overlay sheets: close buttons have aria-label, 44px target, aria-hidden icon', () => {
  const el = appEl();
  renderOverlay(el, {
    filter: 'all',
    historyPeriod: null,
    markPaid: { code: 'K01', tenantName: 'Siti', amount: 1500000, method: 'BCA', paymentRef: '', preview: null },
    advance: {
      code: 'K01',
      tenantName: 'Siti',
      room: { code: 'K01', tenantName: 'Siti', vacant: false, rent: 1500000, dueDay: 5 },
      bills: [],
      form: {
        months: 3,
        startPeriod: '2026-12',
        paidDate: '2026-12-31',
        method: 'Transfer BCA',
        paymentRef: '',
        paymentNote: '',
        preview: null,
        proofThumb: null,
        proofImage: null,
      },
      busy: false,
      error: null,
    },
    attachProof: { billId: 'K01_2026-12', code: 'K01', tenantName: 'Siti', amount: 1500000, method: 'BCA', paymentRef: '', preview: null },
    proof: { roomCode: 'K01', tenantName: 'Siti', amount: 1500000, proofImage: 'data:image/png;base64,AA', paidAtLabel: '', paymentLine: 'BCA' },
    importConfirm: { roomCount: 10, billCount: 3, exportedAtLabel: '31 Des 2026', sizeLabel: '4 KB', fileName: 'backup.json' },
    wa: { message: 'Halo', phone: '6281234567890' },
  });

  const closeButtons = [...el.innerHTML.matchAll(/<button\b[^>]*data-action="close-[a-z-]+"[^>]*>.*?<\/button>/g)].map((m) => m[0]);
  // 6 close actions, each with an aria-label (close-mark-paid/advance/attach/proof sheets also close on backdrop).
  const labelled = closeButtons.filter((b) => /aria-label="Tutup"/.test(b));
  assert.equal(labelled.length, 6, 'every sheet close button needs aria-label="Tutup"');
  for (const b of labelled) assert.match(b, /w-11 h-11/, `close button under 44px: ${b}`);
  assertIconOnlyButtonsLabelled(el.innerHTML, 'overlays');
  assert.doesNotMatch(el.innerHTML, /focus:outline-none/);
});
