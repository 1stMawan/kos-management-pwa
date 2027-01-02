// Pengeluaran (expenses) UI flow tests: dashboard Masuk/Keluar rows, the #/pengeluaran
// screen, the Catat pengeluaran sheet and the add -> render -> delete flow, all over the
// real modules with fake-indexeddb and a minimal element stub.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { clearAllData, getAllRooms, putBill, putRoom } from '../js/db.js';
import { completeSetupWizard, ensureSeeded } from '../js/seed.js';
import {
  renderDashboard,
  renderExpenses,
  renderOverlay,
  todayLocalDate,
} from '../js/render.js';
import { addExpense, deleteExpense } from '../js/actions.js';
import {
  billId,
  dueDateForPeriod,
  escapeHtml,
  formatRupiah,
  monthLabel,
  periodKey,
} from '../js/utils.js';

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

/** The value rendered under a Masuk/Keluar stat label. */
function statValue(html, label) {
  const m = html.match(new RegExp(`>${label}</p>\\s*<p[^>]*>([^<]+)</p>`));
  return m ? m[1].trim() : null;
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
  await completeSetupWizard();
});

test('dashboard shows Masuk and Keluar for the current month plus a Lihat pengeluaran button', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await putBill(makeBill('K01', PERIOD, 'paid', { tenantName: 'Bu Sri', amount: 1000000 }));
  const added = await addExpense({ amount: 250000, date: todayLocalDate(), note: 'Beli galon' });
  assert.equal(added.ok, true);

  const app = el();
  await renderDashboard(app, { filter: 'all' });
  assert.equal(statValue(app.innerHTML, 'Masuk'), formatRupiah(1000000));
  assert.equal(statValue(app.innerHTML, 'Keluar'), formatRupiah(250000));
  assert.ok(app.innerHTML.includes('data-action="open-expenses"'));
  assert.ok(app.innerHTML.includes('>Lihat pengeluaran</button>'));
});

test('dashboard shows Keluar Rp 0 when there are no expenses', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await putBill(makeBill('K01', PERIOD, 'paid', { tenantName: 'Bu Sri', amount: 1000000 }));

  const app = el();
  await renderDashboard(app, { filter: 'all' });
  assert.equal(statValue(app.innerHTML, 'Masuk'), formatRupiah(1000000));
  assert.equal(statValue(app.innerHTML, 'Keluar'), formatRupiah(0));
  assert.ok(app.innerHTML.includes('data-action="open-expenses"'));
});

test('renderExpenses lists the month expenses with notes, amounts, delete ids and the two summary numbers', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await putBill(makeBill('K01', PERIOD, 'paid', { tenantName: 'Bu Sri', amount: 1000000 }));
  const first = await addExpense({ amount: 50000, date: todayLocalDate(), note: 'Beli galon' });
  const second = await addExpense({ amount: 75000, date: todayLocalDate(), note: '   ' });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);

  const app = el();
  await renderExpenses(app, { expensePeriod: PERIOD });
  assert.match(app.innerHTML, />Pengeluaran<\/h1>/);
  assert.ok(app.innerHTML.includes(monthLabel(Y, M)));
  assert.equal(statValue(app.innerHTML, 'Masuk'), formatRupiah(1000000));
  assert.equal(statValue(app.innerHTML, 'Keluar'), formatRupiah(125000));
  assert.ok(app.innerHTML.includes('Beli galon'));
  assert.ok(app.innerHTML.includes('Tanpa catatan'));
  assert.ok(app.innerHTML.includes(formatRupiah(50000)));
  assert.ok(app.innerHTML.includes(formatRupiah(75000)));
  assert.ok(app.innerHTML.includes(`data-action="delete-expense" data-id="${first.expense.id}"`));
  assert.ok(app.innerHTML.includes(`data-action="delete-expense" data-id="${second.expense.id}"`));
  assert.ok(app.innerHTML.includes('data-action="open-expense-form"'));
  assert.ok(app.innerHTML.includes('Tambah pengeluaran'));
  assert.ok(app.innerHTML.includes('data-action="go-kamar"'));
  assert.ok(app.innerHTML.includes('aria-label="Kembali"'));
  assert.ok(app.innerHTML.includes('data-action="expense-month-prev"'));
  assert.ok(app.innerHTML.includes('aria-label="Bulan sebelumnya"'));
  assert.ok(app.innerHTML.includes('data-action="expense-month-next"'));
  assert.ok(app.innerHTML.includes('aria-label="Bulan berikutnya"'));
});

test('renderExpenses sorts the month expenses newest date first and defaults to the current month', async () => {
  const older = await addExpense({ amount: 10000, date: `${PREV}-05`, note: 'Awal bulan' });
  const newer = await addExpense({ amount: 20000, date: `${PREV}-20`, note: 'Akhir bulan' });
  assert.equal(older.ok, true);
  assert.equal(newer.ok, true);

  const app = el();
  await renderExpenses(app, { expensePeriod: PREV });
  const newerAt = app.innerHTML.indexOf('Akhir bulan');
  const olderAt = app.innerHTML.indexOf('Awal bulan');
  assert.ok(newerAt >= 0 && olderAt >= 0 && newerAt < olderAt, 'newest expense renders first');

  const freshState = {};
  await renderExpenses(el(), freshState);
  assert.equal(freshState.expensePeriod, PERIOD);
});

test('renderExpenses only lists the selected month and hides other months expenses', async () => {
  const current = await addExpense({ amount: 30000, date: todayLocalDate(), note: 'Bulan ini' });
  const previous = await addExpense({ amount: 40000, date: `${PREV}-10`, note: 'Bulan lalu' });
  assert.equal(current.ok, true);
  assert.equal(previous.ok, true);

  const cur = el();
  await renderExpenses(cur, { expensePeriod: PERIOD });
  assert.ok(cur.innerHTML.includes('Bulan ini'));
  assert.ok(!cur.innerHTML.includes('Bulan lalu'));
  assert.equal(statValue(cur.innerHTML, 'Keluar'), formatRupiah(30000));

  const prev = el();
  await renderExpenses(prev, { expensePeriod: PREV });
  assert.ok(prev.innerHTML.includes('Bulan lalu'));
  assert.ok(!prev.innerHTML.includes('Bulan ini'));
  assert.equal(statValue(prev.innerHTML, 'Keluar'), formatRupiah(40000));
});

test('an empty month shows Belum ada pengeluaran bulan ini', async () => {
  const added = await addExpense({ amount: 30000, date: todayLocalDate(), note: 'Bulan ini' });
  assert.equal(added.ok, true);

  const app = el();
  await renderExpenses(app, { expensePeriod: PREV2 });
  assert.ok(app.innerHTML.includes('Belum ada pengeluaran bulan ini'));
  assert.equal(statValue(app.innerHTML, 'Masuk'), formatRupiah(0));
  assert.equal(statValue(app.innerHTML, 'Keluar'), formatRupiah(0));
});

test('renderOverlay renders the expense sheet with amount/date/note fields, actions and error line', () => {
  const o = el();
  renderOverlay(o, { expenseForm: { amount: '', date: '2027-01-02', note: '', error: null } });
  assert.ok(o.innerHTML.includes('Catat pengeluaran'));
  assert.ok(o.innerHTML.includes('id="expense-form"'));
  assert.ok(o.innerHTML.includes('onsubmit="return false"'));
  assert.ok(o.innerHTML.includes('name="amount" type="number" min="0" step="1000" inputmode="decimal"'));
  assert.ok(o.innerHTML.includes('Jumlah (Rp)'));
  assert.ok(o.innerHTML.includes('name="date" type="date"'));
  assert.ok(o.innerHTML.includes('value="2027-01-02"'));
  assert.ok(o.innerHTML.includes('Tanggal'));
  assert.ok(o.innerHTML.includes('name="note" type="text"'));
  assert.ok(o.innerHTML.includes('Catatan (opsional)'));
  assert.ok(o.innerHTML.includes('data-action="confirm-expense"'));
  assert.ok(o.innerHTML.includes('Simpan pengeluaran'));
  assert.ok(o.innerHTML.includes('data-action="close-expense-form"'));
  assert.ok(o.innerHTML.includes('aria-label="Tutup"'));
  assert.doesNotMatch(o.innerHTML, /role="alert"/);

  // No date in state falls back to today's local calendar date.
  const dflt = el();
  renderOverlay(dflt, { expenseForm: { amount: '', date: '', note: '', error: null } });
  assert.ok(dflt.innerHTML.includes(`value="${todayLocalDate()}"`));

  // The validation error renders as an alert and the typed values stay in the fields.
  const err = el();
  renderOverlay(err, {
    expenseForm: {
      amount: '0',
      date: '2027-01-02',
      note: 'Beli galon',
      error: 'Jumlah pengeluaran harus lebih dari 0',
    },
  });
  assert.match(err.innerHTML, /role="alert"/);
  assert.ok(err.innerHTML.includes('Jumlah pengeluaran harus lebih dari 0'));
  assert.ok(err.innerHTML.includes('value="0"'));
  assert.ok(err.innerHTML.includes('value="Beli galon"'));

  const idle = el();
  renderOverlay(idle, {});
  assert.equal(idle.innerHTML, '');
});

test('renderExpenses and the sheet escape a <script> note in the row, the aria-label and the input', async () => {
  const evil = '<script>alert(1)</script>';
  const added = await addExpense({ amount: 12000, date: todayLocalDate(), note: evil });
  assert.equal(added.ok, true);

  const app = el();
  await renderExpenses(app, { expensePeriod: PERIOD });
  assert.ok(!app.innerHTML.includes(evil));
  assert.ok(app.innerHTML.includes(escapeHtml(evil)));
  assert.ok(app.innerHTML.includes(`aria-label="Hapus pengeluaran ${escapeHtml(evil)}"`));

  const o = el();
  renderOverlay(o, {
    expenseForm: { amount: '', date: todayLocalDate(), note: evil, error: '<b>rusak</b>' },
  });
  assert.ok(!o.innerHTML.includes(evil));
  assert.ok(o.innerHTML.includes(escapeHtml(evil)));
  assert.ok(!o.innerHTML.includes('<b>rusak</b>'));
  assert.ok(o.innerHTML.includes(escapeHtml('<b>rusak</b>')));
});

test('addExpense then renderExpenses shows the new row and deleteExpense removes it', async () => {
  const app = el();
  const state = { expensePeriod: PERIOD };
  await renderExpenses(app, state);
  assert.ok(app.innerHTML.includes('Belum ada pengeluaran bulan ini'));

  const added = await addExpense({ amount: 85000, date: todayLocalDate(), note: 'Servis pompa' });
  assert.equal(added.ok, true);
  assert.equal(added.message, 'Pengeluaran dicatat');
  const id = added.expense.id;

  await renderExpenses(app, state);
  assert.ok(app.innerHTML.includes('Servis pompa'));
  assert.ok(app.innerHTML.includes(formatRupiah(85000)));
  assert.ok(app.innerHTML.includes(`data-action="delete-expense" data-id="${id}"`));
  assert.ok(!app.innerHTML.includes('Belum ada pengeluaran bulan ini'));
  assert.equal(statValue(app.innerHTML, 'Keluar'), formatRupiah(85000));

  const removed = await deleteExpense(id);
  assert.equal(removed.ok, true);
  assert.equal(removed.message, 'Pengeluaran dihapus');

  await renderExpenses(app, state);
  assert.ok(!app.innerHTML.includes('Servis pompa'));
  assert.ok(!app.innerHTML.includes(`data-id="${id}"`));
  assert.ok(app.innerHTML.includes('Belum ada pengeluaran bulan ini'));
  assert.equal(statValue(app.innerHTML, 'Keluar'), formatRupiah(0));
});

test('new controls are 44px targets and the dashboard keeps exactly one icon-only button', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await putBill(makeBill('K01', PERIOD, 'paid', { tenantName: 'Bu Sri', amount: 1000000 }));
  const added = await addExpense({ amount: 20000, date: todayLocalDate(), note: 'Parkir' });
  assert.equal(added.ok, true);

  const dash = el();
  await renderDashboard(dash, { filter: 'all' });
  const dashIconButtons = [...dash.innerHTML.matchAll(ICON_ONLY_BUTTON)];
  assert.equal(dashIconButtons.length, 1, 'only the header settings button is icon-only');
  const openBtn = dash.innerHTML.match(/<button\b[^>]*data-action="open-expenses"[^>]*>/);
  assert.ok(openBtn, 'dashboard renders the open-expenses button');
  assert.match(openBtn[0], /min-h-\[44px\]/);

  const screen = el();
  await renderExpenses(screen, { expensePeriod: PERIOD });
  const screenButtons = [
    ['go-kamar', /<button\b[^>]*data-action="go-kamar"[^>]*>/],
    ['expense-month-prev', /<button\b[^>]*data-action="expense-month-prev"[^>]*>/],
    ['expense-month-next', /<button\b[^>]*data-action="expense-month-next"[^>]*>/],
    ['open-expense-form', /<button\b[^>]*data-action="open-expense-form"[^>]*>/],
    ['delete-expense', /<button\b[^>]*data-action="delete-expense"[^>]*>/],
  ];
  for (const [action, re] of screenButtons) {
    const m = screen.innerHTML.match(re);
    assert.ok(m, `${action} button rendered`);
    assert.match(m[0], /(w-11 h-11|min-h-\[44px\])/, `${action} is under 44px`);
  }
  const screenIconButtons = [...screen.innerHTML.matchAll(ICON_ONLY_BUTTON)].map((m) => m[0]);
  assert.equal(screenIconButtons.length, 3, 'back + prev + next are icon-only');
  for (const button of screenIconButtons) {
    assert.match(button, /aria-label="[^"]+"/, `icon-only button without aria-label: ${button}`);
    assert.match(button, /aria-hidden="true"/, `icon must be aria-hidden: ${button}`);
  }

  const o = el();
  renderOverlay(o, { expenseForm: { amount: '', date: todayLocalDate(), note: '', error: null } });
  const confirm = o.innerHTML.match(/<button\b[^>]*data-action="confirm-expense"[^>]*>/);
  assert.ok(confirm);
  assert.match(confirm[0], /min-h-\[44px\]/);
  const close = o.innerHTML.match(/<button\b[^>]*data-action="close-expense-form"[^>]*>/);
  assert.ok(close);
  assert.match(close[0], /w-11 h-11/);
  assert.match(close[0], /aria-label="Tutup"/);
});
