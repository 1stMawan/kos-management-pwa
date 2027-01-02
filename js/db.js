const DB_NAME = 'kosku-emerald';
const DB_VERSION = 1;

let dbPromise;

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

export async function exportSnapshot() {
  // All reads must happen inside ONE transaction: awaiting another helper (which opens
  // its own tx) would auto-commit this one and throw InvalidStateError on later use.
  const t = await tx(['rooms', 'bills', 'meta']);
  const [rooms, bills, seeded] = await Promise.all([
    requestToPromise(t.objectStore('rooms').getAll()),
    requestToPromise(t.objectStore('bills').getAll()),
    requestToPromise(t.objectStore('meta').get('seeded')),
  ]);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    seeded: seeded?.value ?? false,
    rooms: rooms.sort((a, b) => a.code.localeCompare(b.code)),
    bills,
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
  const t = await tx(['rooms', 'bills', 'meta'], 'readwrite');
  await requestToPromise(t.objectStore('rooms').clear());
  await requestToPromise(t.objectStore('bills').clear());
  await requestToPromise(t.objectStore('meta').clear());
}

export async function importSnapshot(data, { replace = true } = {}) {
  if (!data || !Array.isArray(data.rooms) || !Array.isArray(data.bills)) {
    throw new Error('Invalid backup format');
  }
  const t = await tx(['rooms', 'bills', 'meta'], 'readwrite');
  if (replace) {
    await requestToPromise(t.objectStore('rooms').clear());
    await requestToPromise(t.objectStore('bills').clear());
  }
  for (const room of data.rooms) {
    await requestToPromise(t.objectStore('rooms').put(room));
  }
  for (const bill of data.bills) {
    await requestToPromise(t.objectStore('bills').put(bill));
  }
  await requestToPromise(
    t.objectStore('meta').put({ key: 'setupComplete', value: true }),
  );
  await requestToPromise(t.objectStore('meta').put({ key: 'demoData', value: false }));
  // The imported dataset is complete: mark it seeded so ensureSeeded() never lays the
  // 10 default rooms over the imported rooms on the next launch.
  await requestToPromise(t.objectStore('meta').put({ key: 'seeded', value: true }));
}
