// Flow tests for the pengeluaran (expenses) data core: js/expenses.js, js/db.js,
// js/actions.js, js/backup.js, js/import-flow.js over fake-indexeddb (real modules).
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  deleteExpense as deleteExpenseRow,
  exportSnapshot,
  getAllExpenses,
  getExpensesForPeriod,
  importSnapshot,
  putBill,
  putExpense,
} from '../js/db.js';
import {
  buildMonthSummary,
  createExpense,
  validateExpenseInput,
} from '../js/expenses.js';
import { addExpense, deleteExpense } from '../js/actions.js';
import { validateSnapshot } from '../js/backup.js';
import { IMPORT_ERROR_TITLES, importSuccessMessage } from '../js/import-flow.js';
import { formatRupiah } from '../js/utils.js';

const DB_NAME = 'kosku-emerald';

function openV1Database() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('rooms', { keyPath: 'code' });
      const bills = db.createObjectStore('bills', { keyPath: 'id' });
      bills.createIndex('by_room', 'roomCode', { unique: false });
      bills.createIndex('by_period', 'period', { unique: false });
      db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Runs FIRST in the file, before the static db.js module has opened anything: builds a
// real version-1 database the way an existing device has it, then reopens it with db.js
// (DB_VERSION 2) and checks the upgrade keeps data and adds the expenses store.
test('upgrading a v1 database to v2 keeps rooms/bills and adds a usable expenses store', async () => {
  const v1 = await openV1Database();
  await new Promise((resolve, reject) => {
    const t = v1.transaction(['rooms', 'bills', 'meta'], 'readwrite');
    t.objectStore('rooms').put({
      code: 'K01',
      vacant: false,
      tenantName: 'Bu Sri',
      phone: '081234567890',
      rent: 1250000,
      dueDay: 5,
    });
    t.objectStore('bills').put({
      id: 'K01_2025-12',
      roomCode: 'K01',
      period: '2025-12',
      amount: 1250000,
      status: 'paid',
      paidAt: '2025-12-05T03:00:00.000Z',
    });
    t.objectStore('meta').put({ key: 'seeded', value: true });
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
  v1.close();

  // Fresh module instance so its cached connection opens straight into the v1 database.
  const upgraded = await import(new URL('../js/db.js?upgrade-test', import.meta.url).href);

  const rooms = await upgraded.getAllRooms();
  assert.deepEqual(rooms.map((r) => r.code), ['K01']);
  assert.equal(rooms[0].tenantName, 'Bu Sri');
  const bills = await upgraded.getAllBills();
  assert.equal(bills.length, 1);
  assert.equal(bills[0].status, 'paid');
  assert.deepEqual(await upgraded.getAllExpenses(), []);

  await upgraded.putExpense({
    id: 'exp_upgrade_1',
    period: '2026-01',
    date: '2026-01-02T05:00:00.000Z',
    amount: 50000,
    note: 'Galon',
    createdAt: '2026-01-02T05:00:00.000Z',
  });
  const stored = await upgraded.getExpensesForPeriod('2026-01');
  assert.deepEqual(stored.map((e) => e.id), ['exp_upgrade_1']);
  assert.equal(stored[0].amount, 50000);

  const version = await new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME);
    req.onsuccess = () => {
      const db = req.result;
      const v = db.version;
      db.close();
      resolve(v);
    };
    req.onerror = () => reject(req.error);
  });
  assert.equal(version, 2);
  await upgraded.clearAllData();
});

test('validateExpenseInput rejects bad amounts, bad dates and future dates; accepts a form input', () => {
  const now = new Date(2027, 0, 15, 10, 0, 0);

  // Amount: finite number > 0, numeric strings accepted.
  for (const amount of [0, -1000, NaN, Infinity, '', '   ', 'abc', undefined, null, {}, []]) {
    const res = validateExpenseInput({ amount, date: '2026-01-05' }, now);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'Jumlah pengeluaran harus lebih dari 0');
    assert.equal(res.values, null);
  }
  const numericString = validateExpenseInput({ amount: ' 50000 ', date: '2026-01-05' }, now);
  assert.equal(numericString.ok, true);
  assert.equal(numericString.values.amount, 50000);

  // Date: real calendar date required; Feb 30 does not exist.
  for (const date of ['2026-02-30', '', 'bukan tanggal', undefined, null, new Date('nope')]) {
    const res = validateExpenseInput({ amount: 50000, date }, now);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'Tanggal pengeluaran tidak valid');
    assert.equal(res.values, null);
  }
  const future = validateExpenseInput({ amount: 50000, date: '2027-01-16' }, now);
  assert.equal(future.ok, false);
  assert.equal(future.error, 'Tanggal pengeluaran tidak boleh di masa depan');
  assert.equal(future.values, null);
  // Today itself is allowed.
  assert.equal(validateExpenseInput({ amount: 50000, date: '2027-01-15' }, now).ok, true);

  // Accepted form input: YYYY-MM-DD resolves to local noon, period from local time.
  const ok = validateExpenseInput(
    { amount: ' 50000 ', date: ' 2026-01-05 ', note: '  Galon air  ' },
    now,
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.error, null);
  assert.deepEqual(ok.values, {
    amount: 50000,
    date: new Date(2026, 0, 5, 12, 0, 0).toISOString(),
    period: '2026-01',
    note: 'Galon air',
  });
  // Empty note becomes ''.
  const noNote = validateExpenseInput({ amount: 20000, date: '2026-01-05' }, now);
  assert.equal(noNote.values.note, '');
});

test('createExpense builds the frozen shape with injectable id/now and refuses invalid input', () => {
  const now = new Date(2026, 2, 4, 9, 30, 0);
  const created = createExpense(
    { amount: 125000, date: '2026-03-04', note: '  Perbaikan kran ' },
    { now, id: 'exp_test_1' },
  );
  assert.equal(created.ok, true);
  assert.equal(created.error, null);
  assert.deepEqual(created.expense, {
    id: 'exp_test_1',
    period: '2026-03',
    date: new Date(2026, 2, 4, 12, 0, 0).toISOString(),
    amount: 125000,
    note: 'Perbaikan kran',
    createdAt: now.toISOString(),
  });

  // Default id format and createdAt.
  const auto = createExpense({ amount: 10000, date: '2026-03-01' }, { now });
  assert.equal(auto.ok, true);
  assert.match(auto.expense.id, new RegExp(`^exp_${now.getTime()}_[a-z0-9]{1,4}$`));
  assert.equal(auto.expense.createdAt, now.toISOString());
  assert.equal(auto.expense.period, '2026-03');

  const bad = createExpense({ amount: -1, date: '2026-03-01' }, { now });
  assert.equal(bad.ok, false);
  assert.equal(bad.expense, null);
  assert.equal(bad.error, 'Jumlah pengeluaran harus lebih dari 0');
});

test('buildMonthSummary sums paid bills and expenses of one period only', () => {
  const bills = [
    { id: 'K01_2026-01', period: '2026-01', status: 'paid', amount: 1250000 },
    { id: 'K02_2026-01', period: '2026-01', status: 'paid', amount: 1000000 },
    { id: 'K03_2026-01', period: '2026-01', status: 'unpaid', amount: 900000 },
    { id: 'K01_2025-12', period: '2025-12', status: 'paid', amount: 1250000 },
  ];
  const expenses = [
    { id: 'e1', period: '2026-01', amount: 150000 },
    { id: 'e2', period: '2026-01', amount: 50000 },
    { id: 'e3', period: '2025-12', amount: 400000 },
    { id: 'e4', period: '2026-02', amount: 70000 },
  ];
  const summary = buildMonthSummary({ bills, expenses, period: '2026-01' });

  assert.equal(summary.ok, true);
  assert.equal(summary.error, null);
  assert.equal(summary.income, 2250000);
  assert.equal(summary.expense, 200000);
  assert.equal(summary.incomeLabel, formatRupiah(2250000));
  assert.equal(summary.expenseLabel, formatRupiah(200000));
  assert.equal(summary.expenseCount, 2);
  // No net/balance field.
  assert.equal('net' in summary, false);
  assert.equal('balance' in summary, false);

  // An empty month is a valid zero summary.
  const empty = buildMonthSummary({ bills, expenses, period: '2026-05' });
  assert.equal(empty.ok, true);
  assert.equal(empty.income, 0);
  assert.equal(empty.expense, 0);
  assert.equal(empty.incomeLabel, 'Rp 0');
  assert.equal(empty.expenseLabel, 'Rp 0');
  assert.equal(empty.expenseCount, 0);
});

test('buildMonthSummary rejects an invalid period without counting anything', () => {
  for (const period of ['2026-13', '2026-00', '2026-1', 'abc', '', undefined, null, 202601]) {
    const res = buildMonthSummary({ bills: [], expenses: [], period });
    assert.deepEqual(res, {
      ok: false,
      error: 'Periode tidak valid',
      income: 0,
      expense: 0,
      incomeLabel: '',
      expenseLabel: '',
      expenseCount: 0,
    });
  }
});

test('addExpense stores a valid expense; invalid input writes nothing', async () => {
  await clearAllData();
  const before = await getAllExpenses();
  assert.equal(before.length, 0);

  const bad = await addExpense({ amount: 0, date: '2025-03-10' });
  assert.deepEqual(bad, {
    ok: false,
    expense: null,
    message: null,
    error: 'Jumlah pengeluaran harus lebih dari 0',
  });
  assert.equal((await getAllExpenses()).length, 0);

  const future = await addExpense({ amount: 20000, date: '2099-01-01' });
  assert.equal(future.ok, false);
  assert.equal(future.error, 'Tanggal pengeluaran tidak boleh di masa depan');
  assert.equal((await getAllExpenses()).length, 0);

  const ok = await addExpense({ amount: '75000', date: '2025-03-10', note: '  Token listrik ' });
  assert.equal(ok.ok, true);
  assert.equal(ok.message, 'Pengeluaran dicatat');
  assert.equal(ok.error, null);
  assert.equal(ok.expense.period, '2025-03');
  assert.equal(ok.expense.amount, 75000);
  assert.equal(ok.expense.note, 'Token listrik');
  assert.match(ok.expense.id, /^exp_/);
  assert.ok(ok.expense.createdAt);

  const stored = await getAllExpenses();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, ok.expense.id);
  assert.equal(stored[0].amount, 75000);
});

test('deleteExpense removes a stored expense and reports a missing id', async () => {
  await clearAllData();
  const added = await addExpense({ amount: 30000, date: '2025-04-02', note: 'Sapu' });
  assert.equal(added.ok, true);

  const removed = await deleteExpense(added.expense.id);
  assert.equal(removed.ok, true);
  assert.equal(removed.message, 'Pengeluaran dihapus');
  assert.equal(removed.error, null);
  assert.equal(removed.expense.id, added.expense.id);
  assert.equal((await getAllExpenses()).length, 0);

  const missing = await deleteExpense('exp_tidak_ada');
  assert.deepEqual(missing, {
    ok: false,
    expense: null,
    message: null,
    error: 'Pengeluaran tidak ditemukan',
  });
});

test('putExpense / getExpensesForPeriod filter by period and sort by date then id', async () => {
  await clearAllData();
  const records = [
    { id: 'exp_c', period: '2025-05', date: '2025-05-20T05:00:00.000Z', amount: 3000, note: 'c' },
    { id: 'exp_a', period: '2025-05', date: '2025-05-01T05:00:00.000Z', amount: 1000, note: 'a' },
    { id: 'exp_b2', period: '2025-05', date: '2025-05-10T05:00:00.000Z', amount: 2000, note: 'b2' },
    { id: 'exp_b1', period: '2025-05', date: '2025-05-10T05:00:00.000Z', amount: 2001, note: 'b1' },
    { id: 'exp_z', period: '2025-06', date: '2025-06-01T05:00:00.000Z', amount: 4000, note: 'z' },
  ];
  for (const record of records) {
    await putExpense({ ...record, createdAt: record.date });
  }

  const may = await getExpensesForPeriod('2025-05');
  assert.deepEqual(may.map((e) => e.id), ['exp_a', 'exp_b1', 'exp_b2', 'exp_c']);
  assert.deepEqual(await getExpensesForPeriod('2025-07'), []);

  const all = await getAllExpenses();
  assert.deepEqual(all.map((e) => e.id), ['exp_a', 'exp_b1', 'exp_b2', 'exp_c', 'exp_z']);

  // putExpense overwrites by id (same keyPath) instead of duplicating.
  await putExpense({ ...records[1], amount: 1500 });
  assert.equal((await getAllExpenses()).length, 5);
  assert.equal((await getExpensesForPeriod('2025-05'))[0].amount, 1500);

  // db-level delete removes the row.
  await deleteExpenseRow('exp_z');
  assert.equal((await getAllExpenses()).length, 4);
});

test('exportSnapshot includes expenses sorted by date then id; snapshot version stays 1', async () => {
  await clearAllData();
  await putBill({
    id: 'K01_2025-05',
    roomCode: 'K01',
    period: '2025-05',
    amount: 1000000,
    status: 'paid',
    paidAt: '2025-05-05T03:00:00.000Z',
  });
  await putExpense({
    id: 'exp_2',
    period: '2025-05',
    date: '2025-05-12T05:00:00.000Z',
    amount: 200000,
    note: 'Listrik',
    createdAt: '2025-05-12T05:00:00.000Z',
  });
  await putExpense({
    id: 'exp_1',
    period: '2025-05',
    date: '2025-05-02T05:00:00.000Z',
    amount: 100000,
    note: 'Air',
    createdAt: '2025-05-02T05:00:00.000Z',
  });

  const snap = await exportSnapshot();
  assert.equal(snap.version, 1);
  assert.equal(Array.isArray(snap.rooms), true);
  assert.equal(snap.bills.length, 1);
  assert.deepEqual(snap.expenses.map((e) => e.id), ['exp_1', 'exp_2']);
  assert.equal(snap.expenses[0].amount, 100000);
  assert.equal(snap.expenses[1].note, 'Listrik');

  // clearAllData wipes expenses too.
  await clearAllData();
  assert.deepEqual(await getAllExpenses(), []);
  assert.equal((await exportSnapshot()).expenses.length, 0);
});

test('an old backup without expenses still validates and imports; local expenses are cleared', async () => {
  await clearAllData();
  await putExpense({
    id: 'exp_local_1',
    period: '2025-05',
    date: '2025-05-02T05:00:00.000Z',
    amount: 90000,
    note: 'Local',
    createdAt: '2025-05-02T05:00:00.000Z',
  });

  const oldBackup = {
    version: 1,
    exportedAt: '2026-12-30T12:00:00.000Z',
    seeded: true,
    rooms: [{ code: 'K01', vacant: false, tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 }],
    bills: [],
  };
  const validation = validateSnapshot(oldBackup);
  assert.equal(validation.ok, true);
  assert.equal(validation.summary.expenseCount, 0);
  assert.equal(importSuccessMessage(validation.summary), 'Backup diimpor: 1 kamar, 0 tagihan');

  await importSnapshot(oldBackup);
  assert.deepEqual(await getAllExpenses(), []);
  const snap = await exportSnapshot();
  assert.deepEqual(snap.rooms.map((r) => r.code), ['K01']);
  assert.deepEqual(snap.expenses, []);
});

test('a new backup with expenses validates, imports and reports the expense count', async () => {
  await clearAllData();
  const newBackup = {
    version: 1,
    exportedAt: '2026-12-30T12:00:00.000Z',
    seeded: true,
    rooms: [{ code: 'K01', vacant: false, tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 }],
    bills: [],
    expenses: [
      {
        id: 'exp_a',
        period: '2025-05',
        date: '2025-05-12T05:00:00.000Z',
        amount: 200000,
        note: 'Listrik',
        createdAt: '2025-05-12T05:00:00.000Z',
      },
      {
        id: 'exp_b',
        period: '2025-06',
        date: '2025-06-02T05:00:00.000Z',
        amount: 85000,
        note: '',
        createdAt: '2025-06-02T05:00:00.000Z',
      },
    ],
  };
  const validation = validateSnapshot(newBackup);
  assert.equal(validation.ok, true);
  assert.equal(validation.summary.expenseCount, 2);
  assert.equal(
    importSuccessMessage(validation.summary),
    'Backup diimpor: 1 kamar, 0 tagihan, 2 pengeluaran',
  );

  await importSnapshot(newBackup);
  const expenses = await getAllExpenses();
  assert.deepEqual(expenses.map((e) => e.id), ['exp_a', 'exp_b']);
  assert.equal(expenses[0].amount, 200000);
  assert.deepEqual(await getExpensesForPeriod('2025-06'), [expenses[1]]);

  // Re-importing a newer file with replace:true mirrors the file exactly.
  await importSnapshot({ ...newBackup, expenses: [newBackup.expenses[0]] });
  assert.deepEqual((await getAllExpenses()).map((e) => e.id), ['exp_a']);
});

test('validateSnapshot rejects a non-array expenses key and bad entries with the new codes', () => {
  const base = {
    version: 1,
    exportedAt: '2026-12-30T12:00:00.000Z',
    seeded: true,
    rooms: [{ code: 'K01', vacant: false, tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 }],
    bills: [],
  };

  const notArray = validateSnapshot({ ...base, expenses: 'nope' });
  assert.equal(notArray.ok, false);
  assert.deepEqual(
    notArray.errors.map((e) => [e.code, e.message]),
    [['EXPENSE_INVALID', 'Daftar pengeluaran (expenses) harus berupa array.']],
  );

  const cases = [
    [{ amount: 1000 }, 'Data pengeluaran ke-1 tidak valid: id wajib diisi.'],
    [{ id: '' }, 'Data pengeluaran ke-1 tidak valid: id wajib diisi.'],
    [
      { id: 'e1', period: '2025-13' },
      'Data pengeluaran ke-1 tidak valid: periode (period) harus berformat YYYY-MM, mis. 2026-12.',
    ],
    [
      { id: 'e1', date: 'bukan tanggal' },
      'Data pengeluaran ke-1 tidak valid: tanggal (date) tidak bisa dibaca.',
    ],
    [
      { id: 'e1', amount: -5 },
      'Data pengeluaran ke-1 tidak valid: jumlah (amount) harus angka 0 atau lebih.',
    ],
    [
      { id: 'e1', amount: '1000' },
      'Data pengeluaran ke-1 tidak valid: jumlah (amount) harus angka 0 atau lebih.',
    ],
    [
      { id: 'e1', note: 42 },
      'Data pengeluaran ke-3 tidak valid: catatan (note) harus berupa teks.',
    ],
  ];
  for (const [entry, message] of cases) {
    const expenses =
      entry.note === 42
        ? [{ id: 'ok1', period: '2025-05', amount: 1 }, { id: 'ok2', period: '2025-05', amount: 2 }, entry]
        : [entry];
    const res = validateSnapshot({ ...base, expenses });
    assert.equal(res.ok, false);
    assert.equal(res.errors[0].code, 'EXPENSE_INVALID');
    assert.equal(res.errors[0].message, message);
  }

  const duplicate = validateSnapshot({
    ...base,
    expenses: [
      { id: 'exp_dup', period: '2025-05', amount: 1000 },
      { id: 'exp_dup', period: '2025-05', amount: 2000 },
    ],
  });
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.errors.some((e) => e.code === 'EXPENSE_DUPLICATE'));
  assert.ok(
    duplicate.errors.some(
      (e) => e.message === 'ID pengeluaran "exp_dup" muncul lebih dari sekali di backup.',
    ),
  );

  // A valid expenses array still validates.
  const ok = validateSnapshot({
    ...base,
    expenses: [{ id: 'exp_ok', period: '2025-05', date: '2025-05-02T05:00:00.000Z', amount: 0, note: '' }],
  });
  assert.equal(ok.ok, true);
});

test('import-flow titles and success message cover the expense codes and expenseCount', () => {
  assert.equal(IMPORT_ERROR_TITLES.EXPENSE_INVALID, 'Data pengeluaran di backup rusak');
  assert.equal(IMPORT_ERROR_TITLES.EXPENSE_DUPLICATE, 'Ada pengeluaran ganda di backup');

  assert.equal(
    importSuccessMessage({ roomCount: 10, billCount: 87 }),
    'Backup diimpor: 10 kamar, 87 tagihan',
  );
  assert.equal(
    importSuccessMessage({ roomCount: 10, billCount: 87, expenseCount: 0 }),
    'Backup diimpor: 10 kamar, 87 tagihan',
  );
  assert.equal(
    importSuccessMessage({ roomCount: 10, billCount: 87, expenseCount: 3 }),
    'Backup diimpor: 10 kamar, 87 tagihan, 3 pengeluaran',
  );
});
