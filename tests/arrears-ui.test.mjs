// Dashboard "Tunggakan" section flow tests: renderDashboard over the real modules
// (js/arrears.js + getAllBills in js/db.js) with fake-indexeddb and an element stub.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { clearAllData, getAllRooms, putBill, putRoom } from '../js/db.js';
import { completeSetupWizard, ensureSeeded } from '../js/seed.js';
import { renderDashboard } from '../js/render.js';
import { billId, dueDateForPeriod, escapeHtml, formatRupiah, monthLabel, periodKey } from '../js/utils.js';

const NOW = new Date();
const Y = NOW.getFullYear();
const M = NOW.getMonth();
const PERIOD = periodKey(Y, M);

function shiftPeriod(period, delta) {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return periodKey(d.getFullYear(), d.getMonth());
}

const PREV = shiftPeriod(PERIOD, -1);
const PREV2 = shiftPeriod(PERIOD, -2);

const ICON_ONLY_BUTTON =
  /<button\b[^>]*>\s*<span class="material-symbols-outlined[^"]*"[^>]*>[a-z_]+<\/span>\s*<\/button>/g;
const ARREARS_SECTION = /<section aria-labelledby="arrears-heading"[\s\S]*?<\/section>/;

function el() {
  return { innerHTML: '' };
}

async function setRoom(code, patch = {}) {
  const rooms = await getAllRooms();
  const base = rooms.find((r) => r.code === code);
  assert.ok(base, `room ${code} exists after seeding`);
  await putRoom({ ...base, ...patch });
}

function makeBill(code, period, status, extra = {}) {
  const [y, m] = period.split('-').map(Number);
  const day = Math.min(extra.dueDay ?? 5, 28);
  return {
    id: billId(code, period),
    roomCode: code,
    period,
    tenantName: extra.tenantName ?? 'Penghuni',
    amount: extra.amount ?? 1000000,
    dueDate: dueDateForPeriod(y, m - 1, day).toISOString(),
    status,
    paidAt: status === 'paid' ? new Date(y, m - 1, 1, 9, 0).toISOString() : null,
    paymentMethod: status === 'paid' ? 'Transfer BCA' : null,
    paymentRef: null,
    paymentNote: status === 'paid' ? 'Transfer BCA' : null,
    proofThumb: null,
    proofImage: null,
  };
}

function periodLabel(period) {
  const [y, m] = period.split('-').map(Number);
  return monthLabel(y, m - 1);
}

function sectionOf(html) {
  const m = html.match(ARREARS_SECTION);
  assert.ok(m, 'dashboard renders the Tunggakan section');
  return m[0];
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
  await completeSetupWizard();
});

test('dashboard renders a Tunggakan row for a past-period unpaid bill on an occupied room', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1500000 });
  await putBill(makeBill('K01', PREV, 'unpaid', { tenantName: 'Bu Sri', amount: 1500000 }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });

  const section = sectionOf(app.innerHTML);
  assert.match(section, /<h2[^>]*>Tunggakan<\/h2>/);
  assert.ok(section.includes(`>Tunggakan: ${formatRupiah(1500000)} dari 1 kamar<`));
  assert.ok(section.includes('data-action="open-detail" data-code="K01"'));
  assert.ok(section.includes('Bu Sri'));
  assert.ok(section.includes(periodLabel(PREV)));
  assert.ok(section.includes(formatRupiah(1500000)));
  assert.ok(!section.includes('kamar kosong'));

  // Section sits after the Pemasukan card and before the status filter chips.
  const pemasukanAt = app.innerHTML.indexOf('Pemasukan');
  const sectionAt = app.innerHTML.indexOf('arrears-heading');
  const filterAt = app.innerHTML.indexOf('data-filter="all"');
  assert.ok(pemasukanAt >= 0 && pemasukanAt < sectionAt && sectionAt < filterAt);
});

test('dashboard groups two past unpaid bills into one room row with 2 bulan and the summed total', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await putBill(makeBill('K01', PREV, 'unpaid', { tenantName: 'Bu Sri', amount: 1000000 }));
  await putBill(makeBill('K01', PREV2, 'unpaid', { tenantName: 'Bu Sri', amount: 500000 }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });

  const section = sectionOf(app.innerHTML);
  assert.equal((section.match(/data-action="open-detail"/g) || []).length, 1);
  assert.ok(section.includes('2 bulan'));
  assert.ok(section.includes(`>${formatRupiah(1500000)}<`));
  assert.ok(section.includes(`Tunggakan: ${formatRupiah(1500000)} dari 1 kamar`));
});

test('vacated room stored debt renders its row from the bill tenant snapshot and counts as kosong', async () => {
  await setRoom('K03', { vacant: true, tenantName: '' });
  await putBill(makeBill('K03', PREV2, 'unpaid', { tenantName: 'Mbak Rina', amount: 900000 }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });

  const section = sectionOf(app.innerHTML);
  assert.ok(section.includes('data-action="open-detail" data-code="K03"'));
  assert.ok(section.includes('Mbak Rina'));
  assert.ok(section.includes(formatRupiah(900000)));
  assert.ok(section.includes(`Tunggakan: ${formatRupiah(900000)} dari 1 kamar (1 kamar kosong)`));
});

test('a room with only a paid past bill renders no Tunggakan section', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await putBill(makeBill('K01', PREV, 'paid', { tenantName: 'Bu Sri', amount: 1000000 }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });

  assert.ok(!app.innerHTML.includes('Tunggakan'));
  assert.ok(!app.innerHTML.includes('arrears-heading'));
});

test('fresh vacant-only data contains no Tunggakan substring at all', async () => {
  const app = el();
  await renderDashboard(app, { filter: 'all' });

  assert.ok(!app.innerHTML.includes('Tunggakan'));
  assert.ok(!app.innerHTML.includes('arrears-heading'));
});

test('tenant name HTML in an arrears row is escaped', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  await setRoom('K01', { vacant: false, tenantName: evil, rent: 1000000 });
  await putBill(makeBill('K01', PREV, 'unpaid', { tenantName: evil, amount: 1000000 }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });

  const section = sectionOf(app.innerHTML);
  assert.ok(!section.includes(evil));
  assert.ok(section.includes(escapeHtml(evil)));
});

test('every button in the section is a 44px target and the dashboard keeps exactly one icon-only button', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await setRoom('K02', { vacant: false, tenantName: 'Pak Budi', rent: 900000 });
  await putBill(makeBill('K01', PREV, 'unpaid', { tenantName: 'Bu Sri', amount: 1000000 }));
  await putBill(makeBill('K02', PREV2, 'unpaid', { tenantName: 'Pak Budi', amount: 900000 }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });

  const section = sectionOf(app.innerHTML);
  const buttons = [...section.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(buttons.length, 2, 'one row button per room with arrears');
  for (const button of buttons) {
    assert.match(button, /min-h-\[44px\]/, `row button lacks a 44px hit target: ${button}`);
  }
  const iconButtons = [...app.innerHTML.matchAll(ICON_ONLY_BUTTON)];
  assert.equal(iconButtons.length, 1, 'only the header settings button is icon-only');
});
