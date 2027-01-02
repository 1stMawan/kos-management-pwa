const DB_NAME = 'kosku-emerald';
const DB_VERSION = 2;

let dbPromise;

/** A non-null, non-array object — the shape `importSnapshot` accepts for `settings`. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains('rooms')) {
          db.createObjectStore('rooms', { keyPath: 'code' });
        }
        if (!db.objectStoreNames.contains('bills')) {
          const bills = db.createObjectStore('bills', { keyPath: 'id' });
          bills.createIndex('by_room', 'roomCode', { unique: false });
          bills.createIndex('by_period', 'period', { unique: false });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('expenses')) {
          const expenses = db.createObjectStore('expenses', { keyPath: 'id' });
          expenses.createIndex('by_period', 'period', { unique: false });
        }
      };
    });
  }
  return dbPromise;
}

function tx(storeNames, mode = 'readonly') {
  return openDb().then((db) => {
    const transaction = db.transaction(storeNames, mode);
    return transaction;
  });
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Run `fn({ store, request })` inside one IndexedDB transaction.
 * `store(name)` returns the object store for that transaction, `request(req)` wraps an
 * IDBRequest in a Promise. A throw from `fn` aborts the transaction, so no partial
 * writes survive; the error is re-thrown to the caller.
 */
export async function runTransaction(storeNames, mode, fn) {
  const t = await tx(storeNames, mode);
  const finished = new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error || new Error('Database transaction failed'));
    t.onabort = () => reject(t.error || new Error('Database transaction aborted'));
  });
  try {
    const result = await fn({
      store: (name) => t.objectStore(name),
      request: requestToPromise,
    });
    await finished;
    return result;
  } catch (err) {
    try {
      t.abort();
    } catch {
      /* transaction already finished or aborted */
    }
    await finished.catch(() => {});
    throw err;
  }
}

export async function getMeta(key) {
  const t = await tx(['meta']);
  return requestToPromise(t.objectStore('meta').get(key));
}

export async function setMeta(key, value) {
  const t = await tx(['meta'], 'readwrite');
  return requestToPromise(t.objectStore('meta').put({ key, value }));
}

export async function getAllRooms() {
  const t = await tx(['rooms']);
  const rooms = await requestToPromise(t.objectStore('rooms').getAll());
  return rooms.sort((a, b) => a.code.localeCompare(b.code));
}

export async function getRoom(code) {
  const t = await tx(['rooms']);
  return requestToPromise(t.objectStore('rooms').get(code));
}

export async function putRoom(room) {
  const t = await tx(['rooms'], 'readwrite');
  return requestToPromise(t.objectStore('rooms').put(room));
}

export async function getBill(id) {
  const t = await tx(['bills']);
  return requestToPromise(t.objectStore('bills').get(id));
}

export async function putBill(bill) {
  const t = await tx(['bills'], 'readwrite');
  return requestToPromise(t.objectStore('bills').put(bill));
}

export async function deleteBill(id) {
  const t = await tx(['bills'], 'readwrite');
  return requestToPromise(t.objectStore('bills').delete(id));
}

export async function getBillsForPeriod(period) {
  const t = await tx(['bills']);
  const store = t.objectStore('bills');
  const all = await requestToPromise(store.getAll());
  return all.filter((b) => b.period === period);
}

/**
 * Every stored bill, sorted by period asc then roomCode asc.
 * Readonly single transaction; never mutates or creates a bill.
 */
export async function getAllBills() {
  const t = await tx(['bills']);
  const all = await requestToPromise(t.objectStore('bills').getAll());
  return all.sort(
    (a, b) =>
      (a.period < b.period ? -1 : a.period > b.period ? 1 : 0) ||
      String(a.roomCode).localeCompare(String(b.roomCode)),
  );
}

export async function getBillsForRoom(roomCode) {
  const t = await tx(['bills']);
  const idx = t.objectStore('bills').index('by_room');
  return requestToPromise(idx.getAll(roomCode));
}

/** Sort expenses by date asc, then id asc (stable order for lists, export and import). */
function compareExpenses(a, b) {
  const ta = Date.parse(a.date);
  const tb = Date.parse(b.date);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
  const byDate = String(a.date).localeCompare(String(b.date));
  if (byDate !== 0) return byDate;
  return String(a.id).localeCompare(String(b.id));
}

export async function getExpensesForPeriod(period) {
  const t = await tx(['expenses']);
  const idx = t.objectStore('expenses').index('by_period');
  const all = await requestToPromise(idx.getAll(period));
  return all.sort(compareExpenses);
}

/** Every stored expense, sorted by date asc then id asc. */
export async function getAllExpenses() {
  const t = await tx(['expenses']);
  const all = await requestToPromise(t.objectStore('expenses').getAll());
  return all.sort(compareExpenses);
}

export async function putExpense(expense) {
  const t = await tx(['expenses'], 'readwrite');
  return requestToPromise(t.objectStore('expenses').put(expense));
}

export async function deleteExpense(id) {
  const t = await tx(['expenses'], 'readwrite');
  return requestToPromise(t.objectStore('expenses').delete(id));
}

export async function exportSnapshot() {
  // All reads must happen inside ONE transaction: awaiting another helper (which opens
  // its own tx) would auto-commit this one and throw InvalidStateError on later use.
  const t = await tx(['rooms', 'bills', 'meta', 'expenses']);
  const [rooms, bills, seeded, expenses, kosName, kosLogo] = await Promise.all([
    requestToPromise(t.objectStore('rooms').getAll()),
    requestToPromise(t.objectStore('bills').getAll()),
    requestToPromise(t.objectStore('meta').get('seeded')),
    requestToPromise(t.objectStore('expenses').getAll()),
    requestToPromise(t.objectStore('meta').get('kosName')),
    requestToPromise(t.objectStore('meta').get('kosLogo')),
  ]);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    seeded: seeded?.value ?? false,
    rooms: rooms.sort((a, b) => a.code.localeCompare(b.code)),
    bills,
    expenses: expenses.sort(compareExpenses),
    settings: {
      kosName: typeof kosName?.value === 'string' ? kosName.value.trim() : '',
      kosLogo: typeof kosLogo?.value === 'string' && kosLogo.value !== '' ? kosLogo.value : null,
    },
  };
}

export async function deleteBillsForRoom(roomCode) {
  const t = await tx(['bills'], 'readwrite');
  const store = t.objectStore('bills');
  const all = await requestToPromise(store.getAll());
  for (const bill of all.filter((b) => b.roomCode === roomCode)) {
    await requestToPromise(store.delete(bill.id));
  }
}

export async function clearAllData() {
  const t = await tx(['rooms', 'bills', 'meta', 'expenses'], 'readwrite');
  await requestToPromise(t.objectStore('rooms').clear());
  await requestToPromise(t.objectStore('bills').clear());
  await requestToPromise(t.objectStore('meta').clear());
  await requestToPromise(t.objectStore('expenses').clear());
}

export async function importSnapshot(data, { replace = true } = {}) {
  if (!data || !Array.isArray(data.rooms) || !Array.isArray(data.bills)) {
    throw new Error('Invalid backup format');
  }
  const t = await tx(['rooms', 'bills', 'meta', 'expenses'], 'readwrite');
  if (replace) {
    await requestToPromise(t.objectStore('rooms').clear());
    await requestToPromise(t.objectStore('bills').clear());
    // The device mirrors the file: an old backup without `expenses` means no expenses.
    await requestToPromise(t.objectStore('expenses').clear());
    // Same mirror rule for general settings: an old backup without `settings` resets
    // kosName / kosLogo to their defaults (a deleted key reads as absent -> default).
    await requestToPromise(t.objectStore('meta').delete('kosName'));
    await requestToPromise(t.objectStore('meta').delete('kosLogo'));
  }
  for (const room of data.rooms) {
    await requestToPromise(t.objectStore('rooms').put(room));
  }
  for (const bill of data.bills) {
    await requestToPromise(t.objectStore('bills').put(bill));
  }
  if (Array.isArray(data.expenses)) {
    for (const expense of data.expenses) {
      await requestToPromise(t.objectStore('expenses').put(expense));
    }
  }
  if (isPlainObject(data.settings)) {
    const { kosName, kosLogo } = data.settings;
    await requestToPromise(
      t.objectStore('meta').put({
        key: 'kosName',
        value: typeof kosName === 'string' ? kosName.trim() : '',
      }),
    );
    await requestToPromise(
      t.objectStore('meta').put({
        key: 'kosLogo',
        value: typeof kosLogo === 'string' && kosLogo !== '' ? kosLogo : null,
      }),
    );
  }
  await requestToPromise(
    t.objectStore('meta').put({ key: 'setupComplete', value: true }),
  );
  await requestToPromise(t.objectStore('meta').put({ key: 'demoData', value: false }));
  // The imported dataset is complete: mark it seeded so ensureSeeded() never lays the
  // 10 default rooms over the imported rooms on the next launch.
  await requestToPromise(t.objectStore('meta').put({ key: 'seeded', value: true }));
}
