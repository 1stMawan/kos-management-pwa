// Flow gate for the "Hapus" action on past unpaid bills in the room "Tagihan" list:
// billing-view canDelete flag, render.js delete-bill button and the deleteUnpaidBill flow.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  getBill,
  getBillsForRoom,
  putBill,
  putRoom,
} from '../js/db.js';
import { ensureSeeded } from '../js/seed.js';
import { deleteUnpaidBill } from '../js/actions.js';
import { renderDetail } from '../js/render.js';
import { tagihanRow, tagihanRows } from '../js/billing-view.js';
import { dueDateForPeriod, monthLabel, parsePeriod, periodKey } from '../js/utils.js';

const NOW = new Date();
const RENT = 1250000;

function periodAt(offset) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() + offset, 1);
  return periodKey(d.getFullYear(), d.getMonth());
}

const CURRENT = periodAt(0);

function label(period) {
  const { year, monthIndex } = parsePeriod(period);
  return monthLabel(year, monthIndex);
}

function makeRoom(code, extra = {}) {
  return {
    code,
    vacant: false,
    tenantName: `Penghuni ${code}`,
    phone: '081234567890',
    rent: RENT,
    dueDay: 5,
    amenities: '',
    occupation: '',
    area: '',
    moveInDate: null,
    emergencyName: null,
    emergencyPhone: null,
    ...extra,
  };
}

function makeBill({ code = 'K01', offset = 0, status = 'unpaid', proof = false } = {}) {
  const period = periodAt(offset);
  const { year, monthIndex } = parsePeriod(period);
  return {
    id: `${code}_${period}`,
    roomCode: code,
    period,
    tenantName: 'Bu Sri',
    amount: RENT,
    dueDate: dueDateForPeriod(year, monthIndex, 5).toISOString(),
    status,
    paidAt: status === 'paid' ? `${period}-05T03:00:00.000Z` : null,
    proofThumb: proof ? 'data:image/jpeg;base64,THUMB' : null,
    proofImage: proof ? 'data:image/jpeg;base64,IMAGE' : null,
    paymentMethod: status === 'paid' ? 'Transfer BCA' : null,
    paymentRef: status === 'paid' ? 'TRX-OLD' : null,
    paymentNote: status === 'paid' ? 'Transfer BCA • TRX-OLD' : null,
  };
}

/** Rows of the "Tagihan" section rendered by renderDetail. */
function tagihanRowsFromHtml(html) {
  const start = html.indexOf('aria-labelledby="tagihan-heading"');
  assert.ok(start >= 0, 'detail has no Tagihan section');
  const section = html.slice(start);
  const rows = [...section.matchAll(/<article[^>]*data-bill-id="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)].map(
    (m) => ({ id: m[1], body: m[2] }),
  );
  return { section, rows };
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
  await putRoom(makeRoom('K01'));
  await putRoom(makeRoom('K02', { vacant: true, tenantName: '' }));
});

test('tagihanRow flags only past unpaid bills as deletable', () => {
  const bills = [
    makeBill({ offset: -2 }), // past unpaid
    makeBill({ offset: 0 }), // current unpaid
    makeBill({ offset: -1, status: 'paid' }), // past paid
    makeBill({ offset: 0, status: 'paid' }), // current paid
  ];
  const rows = tagihanRows(bills, CURRENT);
  const byId = new Map(rows.map((r) => [r.id, r]));

  const pastUnpaid = byId.get(bills[0].id);
  assert.equal(pastUnpaid.canDelete, true);
  assert.equal(pastUnpaid.canMarkPaid, true);
  assert.equal(pastUnpaid.canUndo, false);

  const currentUnpaid = byId.get(bills[1].id);
  assert.equal(currentUnpaid.canDelete, false);
  assert.equal(currentUnpaid.canMarkPaid, false);

  const pastPaid = byId.get(bills[2].id);
  assert.equal(pastPaid.canDelete, false);
  assert.equal(pastPaid.canUndo, true);
  assert.equal(pastPaid.canView, true);

  const currentPaid = byId.get(bills[3].id);
  assert.equal(currentPaid.canDelete, false);
  assert.equal(tagihanRow(bills[0], CURRENT).canDelete, true);
});

test('renderDetail renders the Hapus button on a past unpaid bill with aria-label and 44px target', async () => {
  await putBill(makeBill({ offset: -2 })); // past unpaid
  await putBill(makeBill({ offset: -1, status: 'paid', proof: true })); // past paid
  const el = { innerHTML: '' };
  await renderDetail(el, 'K01');
  const { section, rows } = tagihanRowsFromHtml(el.innerHTML);

  const pastUnpaidId = `K01_${periodAt(-2)}`;
  const row = rows.find((r) => r.id === pastUnpaidId);
  assert.ok(row, 'past unpaid bill row missing');
  assert.match(row.body, new RegExp(`data-action="delete-bill" data-id="${pastUnpaidId}"`));
  assert.match(row.body, new RegExp(`aria-label="Hapus tagihan ${label(periodAt(-2))}"`));
  assert.match(row.body, />Hapus<\/button>/);
  const button = row.body.match(/<button\b[^>]*data-action="delete-bill"[^>]*>/);
  assert.ok(button, 'delete-bill button missing');
  assert.match(button[0], /min-h-\[44px\]/);
  assert.match(button[0], /text-error/);
  // Mark-paid stays offered next to Hapus for a past unpaid bill.
  assert.match(row.body, new RegExp(`data-action="mark-paid-bill" data-id="${pastUnpaidId}"`));

  // Every button in the Tagihan section is a 44px target.
  for (const btn of section.matchAll(/<button\b[^>]*>/g)) {
    assert.match(btn[0], /min-h-\[44px\]/, `button under 44px: ${btn[0]}`);
  }
});

test('current-period and paid rows never offer the delete button', async () => {
  const pastPaid = makeBill({ offset: -1, status: 'paid', proof: true });
  await putBill(pastPaid);
  await putBill(makeBill({ offset: 0 })); // current unpaid
  const el = { innerHTML: '' };
  await renderDetail(el, 'K01');
  const { section, rows } = tagihanRowsFromHtml(el.innerHTML);

  const currentRow = rows.find((r) => r.id === `K01_${CURRENT}`);
  assert.ok(currentRow);
  assert.equal(currentRow.body.includes('<button'), false, 'current bill has no buttons in the list');

  const paidRow = rows.find((r) => r.id === pastPaid.id);
  assert.ok(paidRow);
  assert.match(paidRow.body, new RegExp(`data-action="view-proof" data-id="${pastPaid.id}"`));
  assert.match(paidRow.body, new RegExp(`data-action="undo-paid-bill" data-id="${pastPaid.id}"`));
  assert.equal(paidRow.body.includes('delete-bill'), false, 'paid row must not offer Hapus');
  assert.equal(section.includes('delete-bill'), false, 'no delete button anywhere in the section');
});

test('deleting a past unpaid bill removes it from storage and the rendered list while other bills stay', async () => {
  const old = makeBill({ offset: -2 });
  const paid = makeBill({ offset: -1, status: 'paid', proof: true });
  await putBill(old);
  await putBill(paid);
  await putBill(makeBill({ offset: 0 }));

  const before = { innerHTML: '' };
  await renderDetail(before, 'K01');
  const beforeRows = tagihanRowsFromHtml(before.innerHTML).rows;
  assert.ok(beforeRows.find((r) => r.id === old.id)?.body.includes('data-action="delete-bill"'));
  assert.equal(before.innerHTML.includes('delete-bill'), true);

  const res = await deleteUnpaidBill(old.id);
  assert.equal(res.ok, true);
  assert.equal(res.message, `Tagihan ${label(periodAt(-2))} dihapus`);
  assert.equal(await getBill(old.id), undefined);

  const after = { innerHTML: '' };
  await renderDetail(after, 'K01');
  const afterRows = tagihanRowsFromHtml(after.innerHTML).rows;
  assert.deepEqual(
    afterRows.map((r) => r.id),
    [`K01_${CURRENT}`, paid.id],
  );
  assert.equal(after.innerHTML.includes(`data-bill-id="${old.id}"`), false);
  assert.equal(after.innerHTML.includes('delete-bill'), false, 'no past unpaid bill left to delete');
  assert.deepEqual((await getBillsForRoom('K01')).map((b) => b.id).sort(), [`K01_${CURRENT}`, paid.id].sort());
});

test('a paid bill is refused by deleteUnpaidBill and the markup never offered the button', async () => {
  const paid = makeBill({ offset: -1, status: 'paid', proof: true });
  await putBill(paid);

  const el = { innerHTML: '' };
  await renderDetail(el, 'K01');
  const row = tagihanRowsFromHtml(el.innerHTML).rows.find((r) => r.id === paid.id);
  assert.ok(row);
  assert.equal(row.body.includes('delete-bill'), false);
  assert.equal(el.innerHTML.includes('delete-bill'), false);

  const res = await deleteUnpaidBill(paid.id);
  assert.equal(res.ok, false);
  assert.equal(res.message, null);
  assert.equal(res.error, 'Tagihan sudah lunas — batalkan status lunas dulu');
  assert.deepEqual(await getBill(paid.id), paid);
});

test("a vacated room's stored past unpaid debt still offers Hapus and can be deleted", async () => {
  const debt = makeBill({ code: 'K02', offset: -2 });
  const paid = makeBill({ code: 'K02', offset: -4, status: 'paid', proof: true });
  await putBill(debt);
  await putBill(paid);

  const before = { innerHTML: '' };
  await renderDetail(before, 'K02');
  const rows = tagihanRowsFromHtml(before.innerHTML).rows;
  const debtRow = rows.find((r) => r.id === debt.id);
  assert.ok(debtRow);
  assert.match(debtRow.body, new RegExp(`data-action="delete-bill" data-id="${debt.id}"`));
  const paidRow = rows.find((r) => r.id === paid.id);
  assert.ok(paidRow);
  assert.equal(paidRow.body.includes('delete-bill'), false);

  const res = await deleteUnpaidBill(debt.id);
  assert.equal(res.ok, true);
  assert.equal(res.message, `Tagihan ${label(periodAt(-2))} dihapus`);

  const after = { innerHTML: '' };
  await renderDetail(after, 'K02');
  const afterRows = tagihanRowsFromHtml(after.innerHTML).rows;
  assert.deepEqual(
    afterRows.map((r) => r.id),
    [paid.id],
  );
  assert.equal(after.innerHTML.includes('delete-bill'), false);
  assert.deepEqual(await getBill(paid.id), paid);
});
