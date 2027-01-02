// Flow gate for the "Tanggal bayar" field surfaced on the mark-paid and attach-proof
// overlays: rendered input markup, the sheet state it reads, and the paidAt round trip
// through the real actions over fake-indexeddb.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { clearAllData, getBill, putBill } from '../js/db.js';
import { ensureSeeded } from '../js/seed.js';
import {
  completeMarkPaid,
  completeMarkPaidBill,
  openAttachProofSheet,
  openMarkPaidBill,
  openMarkPaidSheet,
  saveAttachedProof,
} from '../js/actions.js';
import { saveRoomEdit } from '../js/room-save.js';
import { renderDetail, renderHistory, renderOverlay } from '../js/render.js';
import { billId, dueDateForPeriod, periodKey } from '../js/utils.js';

const NOW = new Date();
const CURRENT = periodKey(NOW.getFullYear(), NOW.getMonth());
const PAID_YMD = '2026-10-05';
const PAID_ISO = new Date(2026, 9, 5, 12, 0, 0).toISOString();

const OCCUPY_FIELDS = {
  tenantName: 'Bu Sri',
  phone: '081234567890',
  rent: 1250000,
  dueDay: 5,
  amenities: 'Kipas + KM Luar',
};

function roomForm(fields) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, String(value));
  return fd;
}

function overlayEl() {
  return { innerHTML: '' };
}

function paidAtInputHtml(html) {
  const match = html.match(/<input\b[^>]*name="paidAt"[^>]*>/);
  assert.ok(match, 'overlay has no paidAt input');
  return match[0];
}

/** Label block wrapping the paidAt date input: the visible label and helper text. */
function paidAtLabelHtml(html) {
  const match = html.match(
    /<label\b[^>]*>(?:(?!<\/label>)[\s\S])*<input\b[^>]*name="paidAt"[^>]*>(?:(?!<\/label>)[\s\S])*<\/label>/,
  );
  assert.ok(match, 'paidAt input is not inside a <label>');
  return match[0];
}

function inputValue(inputHtml) {
  const match = inputHtml.match(/\bvalue="([^"]*)"/);
  return match ? match[1] : null;
}

function markPaidSheet(overrides = {}) {
  return {
    code: 'K01',
    tenantName: 'Bu Sri',
    amount: 1250000,
    period: CURRENT,
    method: 'Transfer BCA',
    paymentRef: '',
    preview: null,
    proofThumb: null,
    proofImage: null,
    ...overrides,
  };
}

function unpaidBill(period) {
  return {
    id: billId('K01', period),
    roomCode: 'K01',
    period,
    tenantName: 'Bu Sri',
    amount: 1250000,
    dueDate: dueDateForPeriod(2026, 9, 5).toISOString(),
    status: 'unpaid',
    paidAt: null,
    proofThumb: null,
    proofImage: null,
    paymentMethod: null,
    paymentRef: null,
    paymentNote: null,
  };
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
  const saved = await saveRoomEdit('K01', roomForm(OCCUPY_FIELDS));
  assert.equal(saved.ok, true);
});

test('mark-paid overlay renders a labelled Tanggal bayar date input before the method select', () => {
  const el = overlayEl();
  renderOverlay(el, { markPaid: markPaidSheet() });

  const input = paidAtInputHtml(el.innerHTML);
  assert.match(input, /\btype="date"/);
  assert.match(input, /\bname="paidAt"/);
  assert.match(input, /\bvalue=""/);
  assert.match(input, /font-mono/);
  assert.match(input, /focus:border-primary/);

  const label = paidAtLabelHtml(el.innerHTML);
  assert.match(label, />Tanggal bayar</);
  assert.match(label, />Kosongkan untuk tanggal hari ini</);

  assert.ok(
    el.innerHTML.indexOf('name="paidAt"') < el.innerHTML.indexOf('name="paymentMethod"'),
    'Tanggal bayar must come before the payment method select',
  );
});

test('mark-paid overlay prefills Tanggal bayar from sheet.paidAt and stays empty for a fresh sheet', async () => {
  const prefilled = overlayEl();
  renderOverlay(prefilled, { markPaid: markPaidSheet({ paidAt: PAID_YMD }) });
  assert.equal(inputValue(paidAtInputHtml(prefilled.innerHTML)), PAID_YMD);

  // The sheets opened by openMarkPaidSheet / openMarkPaidBill carry no paidAt.
  const fresh = await openMarkPaidSheet('K01');
  assert.equal(fresh.paidAt, undefined);
  const billSheet = await openMarkPaidBill(fresh.billId);
  assert.ok(billSheet);
  assert.equal(billSheet.paidAt, undefined);

  const el = overlayEl();
  renderOverlay(el, { markPaid: billSheet });
  assert.equal(inputValue(paidAtInputHtml(el.innerHTML)), '');
});

test('attach-proof overlay renders Tanggal bayar as the local date prefilled from openAttachProofSheet', async () => {
  await completeMarkPaid('K01', { method: 'Transfer BCA', paidAt: PAID_YMD }, { markPaid: null });
  const id = billId('K01', CURRENT);

  const sheet = await openAttachProofSheet(id);
  assert.equal(sheet.paidAt, PAID_ISO, 'the sheet state stays the stored timestamp');

  const el = overlayEl();
  renderOverlay(el, { attachProof: sheet });
  const input = paidAtInputHtml(el.innerHTML);
  assert.match(input, /\btype="date"/);
  // A browser discards a non-YYYY-MM-DD date value, so the view renders the local day.
  assert.equal(inputValue(input), PAID_YMD);
  assert.notEqual(inputValue(input), sheet.paidAt);
  assert.ok(
    el.innerHTML.indexOf('name="paidAt"') < el.innerHTML.indexOf('name="paymentMethod"'),
    'Tanggal bayar must come before the payment method select',
  );
  const label = paidAtLabelHtml(el.innerHTML);
  assert.match(label, />Tanggal bayar</);
  assert.match(label, />Kosongkan untuk mempertahankan tanggal tercatat</);

  // A legacy paid bill without a stored date renders an empty field.
  await putBill({ ...(await getBill(id)), paidAt: null });
  const legacy = await openAttachProofSheet(id);
  assert.equal(legacy.paidAt, '');
  const legacyEl = overlayEl();
  renderOverlay(legacyEl, { attachProof: legacy });
  assert.equal(inputValue(paidAtInputHtml(legacyEl.innerHTML)), '');
});

test('Tanggal bayar input renders local YYYY-MM-DD for an ISO timestamp and blanks unusable values', () => {
  const isoEl = overlayEl();
  renderOverlay(isoEl, { markPaid: markPaidSheet({ paidAt: PAID_ISO }) });
  assert.equal(inputValue(paidAtInputHtml(isoEl.innerHTML)), PAID_YMD);

  const badEl = overlayEl();
  renderOverlay(badEl, { markPaid: markPaidSheet({ paidAt: 'bukan-tanggal' }) });
  assert.equal(inputValue(paidAtInputHtml(badEl.innerHTML)), '');
});

test('late payment from the mark-paid sheet stores the given date and detail/history show October', async () => {
  // Create the current unpaid bill, as the dashboard/detail does before opening the sheet.
  const created = await openMarkPaidSheet('K01');
  assert.ok(created);
  const id = created.billId;

  const sheet = await openMarkPaidBill(id);
  assert.ok(sheet, 'openMarkPaidBill returns the unpaid bill');
  assert.equal(sheet.billId, id);

  // js/app.js opens the bill-mode sheet exactly like this before calling the action.
  const state = { markPaid: { ...sheet, mode: 'bill' } };
  const result = await completeMarkPaidBill(
    state.markPaid.billId,
    { method: 'Transfer BCA', paidAt: PAID_YMD },
    state,
  );
  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.equal(result.bill.paidAt, PAID_ISO);
  assert.equal(state.markPaid, null);

  const stored = await getBill(id);
  assert.equal(stored.status, 'paid');
  assert.equal(stored.paidAt, PAID_ISO);
  assert.equal(stored.paymentMethod, 'Transfer BCA');

  const detail = overlayEl();
  await renderDetail(detail, 'K01');
  assert.match(detail.innerHTML, /Dibayar 5 Okt 2026/);

  const history = overlayEl();
  await renderHistory(history, { historyPeriod: CURRENT });
  assert.match(history.innerHTML, /5 Okt/);
  assert.match(history.innerHTML, /K01/);
});

test('invalid paidAt through completeMarkPaidBill refuses the write and leaves the bill untouched', async () => {
  const bill = unpaidBill('2026-10');
  await putBill(bill);
  const before = await getBill(bill.id);
  const sheet = await openMarkPaidBill(bill.id);
  assert.ok(sheet);
  const opened = { ...sheet, mode: 'bill' };
  const state = { markPaid: opened };

  const result = await completeMarkPaidBill(
    opened.billId,
    { method: 'Transfer BCA', paidAt: '2026-02-30' },
    state,
  );
  assert.equal(result.ok, false);
  assert.equal(result.message, null);
  assert.equal(result.error, 'Tanggal pembayaran tidak valid');
  assert.deepEqual(await getBill(bill.id), before);
  assert.equal(state.markPaid, opened, 'the sheet stays open for a retry');
});

test('saveAttachedProof corrects the stored paidAt from the attach-proof sheet', async () => {
  await completeMarkPaid('K01', { method: 'Tunai' }, { markPaid: null });
  const id = billId('K01', CURRENT);
  const sheet = await openAttachProofSheet(id);
  const state = { attachProof: sheet };

  const message = await saveAttachedProof(
    {
      billId: id,
      method: 'Transfer BCA',
      paymentRef: 'TRX-55',
      paidAt: PAID_YMD,
      proofThumb: null,
      proofImage: null,
    },
    state,
  );
  assert.equal(message, 'Bukti transfer disimpan');
  assert.equal(state.attachProof, null);

  const stored = await getBill(id);
  assert.equal(stored.paidAt, PAID_ISO);
  assert.equal(stored.paymentMethod, 'Transfer BCA');
  assert.equal(stored.paymentRef, 'TRX-55');
});

test('renderOverlay with no open sheet renders an empty overlay', () => {
  const el = overlayEl();
  el.innerHTML = '<p>stale</p>';
  renderOverlay(el, {
    filter: 'all',
    historyPeriod: null,
    wa: null,
    markPaid: null,
    advance: null,
    attachProof: null,
    backfill: null,
    proof: null,
    importConfirm: null,
    toast: null,
  });
  assert.equal(el.innerHTML, '');
});
