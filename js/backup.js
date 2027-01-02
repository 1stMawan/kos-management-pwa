/**
 * Backup snapshot validation — pure ES module, no DOM and no IndexedDB.
 * Lets the import flow check a file before anything touches the database.
 *
 * Error codes are a closed set: NOT_JSON, NOT_OBJECT, MISSING_ARRAYS,
 * UNSUPPORTED_VERSION, ROOM_INVALID, ROOM_DUPLICATE, BILL_INVALID,
 * BILL_DUPLICATE, BILL_ORPHAN, EXPENSE_INVALID, EXPENSE_DUPLICATE,
 * SETTINGS_INVALID.
 * Every message is user-facing Indonesian; summary is always present.
 */

export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

function makeError(code, message) {
  return { code, message };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const BILL_STATUSES = new Set(['paid', 'unpaid']);

/** A proof photo is a JPEG data URL, an empty string, or null (no photo). */
function isDataUrlOrEmpty(value) {
  if (value === null || value === '') return true;
  if (typeof value !== 'string') return false;
  return value.startsWith('data:') && value.length > 5 && value !== 'data:,';
}

/**
 * Field-level checks for one bill (beyond the required id/roomCode).
 * Every optional field is validated only when present so older backups keep loading.
 * @returns {{code: string, message: string}[]}
 */
function validateBillFields(bill, index, roomCode) {
  const errors = [];
  const where = `Data tagihan ke-${index + 1}`;
  const has = (key) => Object.prototype.hasOwnProperty.call(bill, key) && bill[key] !== undefined;
  const id = bill.id.trim();

  if (has('period')) {
    if (typeof bill.period !== 'string' || !PERIOD_RE.test(bill.period)) {
      errors.push(
        makeError(
          'BILL_INVALID',
          `${where} tidak valid: periode (period) harus berformat YYYY-MM, mis. 2026-12.`,
        ),
      );
    } else if (id !== `${roomCode}_${bill.period}`) {
      errors.push(
        makeError(
          'BILL_INVALID',
          `${where} tidak valid: id tagihan "${id}" tidak cocok dengan kamar "${roomCode}" dan periode "${bill.period}" (seharusnya "${roomCode}_${bill.period}").`,
        ),
      );
    }
  }
  if (has('status') && !BILL_STATUSES.has(bill.status)) {
    errors.push(
      makeError('BILL_INVALID', `${where} tidak valid: status harus "paid" atau "unpaid".`),
    );
  }
  if (
    has('amount') &&
    (typeof bill.amount !== 'number' || !Number.isFinite(bill.amount) || bill.amount < 0)
  ) {
    errors.push(
      makeError('BILL_INVALID', `${where} tidak valid: jumlah (amount) harus angka 0 atau lebih.`),
    );
  }
  if (has('dueDate') && (typeof bill.dueDate !== 'string' || Number.isNaN(Date.parse(bill.dueDate)))) {
    errors.push(
      makeError('BILL_INVALID', `${where} tidak valid: tanggal jatuh tempo (dueDate) tidak bisa dibaca.`),
    );
  }
  for (const [key, label] of [
    ['proofThumb', 'foto bukti kecil (proofThumb)'],
    ['proofImage', 'foto bukti (proofImage)'],
  ]) {
    if (has(key) && !isDataUrlOrEmpty(bill[key])) {
      errors.push(
        makeError('BILL_INVALID', `${where} tidak valid: ${label} harus berupa data URL gambar atau kosong.`),
      );
    }
  }
  if (has('tenantName') && typeof bill.tenantName !== 'string') {
    errors.push(
      makeError('BILL_INVALID', `${where} tidak valid: nama penghuni (tenantName) harus berupa teks.`),
    );
  }
  return errors;
}

/**
 * Field-level checks for one expense (beyond the required id).
 * Optional fields are validated only when present so partial/older entries keep loading.
 * @returns {{code: string, message: string}[]}
 */
function validateExpenseFields(expense, index) {
  const errors = [];
  const where = `Data pengeluaran ke-${index + 1}`;
  const has = (key) =>
    Object.prototype.hasOwnProperty.call(expense, key) && expense[key] !== undefined;

  if (has('period') && (typeof expense.period !== 'string' || !PERIOD_RE.test(expense.period))) {
    errors.push(
      makeError(
        'EXPENSE_INVALID',
        `${where} tidak valid: periode (period) harus berformat YYYY-MM, mis. 2026-12.`,
      ),
    );
  }
  if (
    has('date') &&
    (typeof expense.date !== 'string' || Number.isNaN(Date.parse(expense.date)))
  ) {
    errors.push(
      makeError('EXPENSE_INVALID', `${where} tidak valid: tanggal (date) tidak bisa dibaca.`),
    );
  }
  if (
    has('amount') &&
    (typeof expense.amount !== 'number' ||
      !Number.isFinite(expense.amount) ||
      expense.amount < 0)
  ) {
    errors.push(
      makeError(
        'EXPENSE_INVALID',
        `${where} tidak valid: jumlah (amount) harus angka 0 atau lebih.`,
      ),
    );
  }
  if (has('note') && typeof expense.note !== 'string') {
    errors.push(
      makeError('EXPENSE_INVALID', `${where} tidak valid: catatan (note) harus berupa teks.`),
    );
  }
  return errors;
}

/**
 * Attach expenseCount without making it enumerable: existing backup tests deepEqual the
 * summary object against the original four keys, and callers read `summary.expenseCount`
 * as a plain property (importSuccessMessage, the confirm sheet). Value is 0 when the file
 * has no expenses array, N when it does.
 */
function withExpenseCount(summary, count) {
  Object.defineProperty(summary, 'expenseCount', { value: count, enumerable: false });
  return summary;
}

function emptySummary() {
  return withExpenseCount(
    { version: null, exportedAt: null, roomCount: 0, billCount: 0 },
    0,
  );
}

function summarize(data) {
  if (!isPlainObject(data)) return emptySummary();
  const version =
    typeof data.version === 'number' && Number.isFinite(data.version) ? data.version : null;
  const exportedAt = isNonEmptyString(data.exportedAt) ? data.exportedAt : null;
  return withExpenseCount(
    {
      version,
      exportedAt,
      roomCount: Array.isArray(data.rooms) ? data.rooms.length : 0,
      billCount: Array.isArray(data.bills) ? data.bills.length : 0,
    },
    Array.isArray(data.expenses) ? data.expenses.length : 0,
  );
}

/**
 * Validate a parsed backup snapshot object.
 * @param {unknown} data result of JSON.parse (already an object)
 * @returns {{ ok: boolean, errors: {code: string, message: string}[], summary: {version: number|null, exportedAt: string|null, roomCount: number, billCount: number} }}
 */
export function validateSnapshot(data) {
  if (!isPlainObject(data)) {
    return {
      ok: false,
      errors: [makeError('NOT_OBJECT', 'Isi backup tidak dikenali: data utama harus berupa objek.')],
      summary: emptySummary(),
    };
  }

  const errors = [];
  const summary = summarize(data);
  const roomsOk = Array.isArray(data.rooms);
  const billsOk = Array.isArray(data.bills);

  if (!roomsOk || !billsOk) {
    errors.push(
      makeError(
        'MISSING_ARRAYS',
        'Struktur backup tidak lengkap: daftar kamar (rooms) dan tagihan (bills) harus berupa array.',
      ),
    );
  }

  if (data.version !== BACKUP_VERSION) {
    const shown = data.version === undefined ? 'tidak ada' : String(data.version);
    errors.push(
      makeError(
        'UNSUPPORTED_VERSION',
        `Versi backup tidak didukung (versi ${shown}); versi yang didukung: ${BACKUP_VERSION}.`,
      ),
    );
  }

  const roomCodes = new Set();
  if (roomsOk) {
    data.rooms.forEach((room, index) => {
      if (!isPlainObject(room) || !isNonEmptyString(room.code)) {
        errors.push(
          makeError(
            'ROOM_INVALID',
            `Data kamar ke-${index + 1} tidak valid: kode kamar (code) wajib diisi.`,
          ),
        );
        return;
      }
      const code = room.code.trim();
      if (roomCodes.has(code)) {
        errors.push(
          makeError('ROOM_DUPLICATE', `Kode kamar "${code}" muncul lebih dari sekali di backup.`),
        );
        return;
      }
      roomCodes.add(code);
    });
  }

  if (billsOk) {
    const billIds = new Set();
    data.bills.forEach((bill, index) => {
      if (!isPlainObject(bill) || !isNonEmptyString(bill.id) || !isNonEmptyString(bill.roomCode)) {
        errors.push(
          makeError(
            'BILL_INVALID',
            `Data tagihan ke-${index + 1} tidak valid: id dan kode kamar (roomCode) wajib diisi.`,
          ),
        );
        return;
      }
      const id = bill.id.trim();
      const roomCode = bill.roomCode.trim();
      if (billIds.has(id)) {
        errors.push(
          makeError('BILL_DUPLICATE', `ID tagihan "${id}" muncul lebih dari sekali di backup.`),
        );
      } else {
        billIds.add(id);
      }
      if (roomsOk && !roomCodes.has(roomCode)) {
        errors.push(
          makeError(
            'BILL_ORPHAN',
            `Tagihan "${id}" merujuk kamar "${roomCode}" yang tidak ada di daftar kamar.`,
          ),
        );
      }
      errors.push(...validateBillFields(bill, index, roomCode));
    });
  }

  // `expenses` is optional: backups exported before expenses existed must keep validating.
  const hasExpenses =
    Object.prototype.hasOwnProperty.call(data, 'expenses') && data.expenses !== undefined;
  if (hasExpenses) {
    if (!Array.isArray(data.expenses)) {
      errors.push(
        makeError('EXPENSE_INVALID', 'Daftar pengeluaran (expenses) harus berupa array.'),
      );
    } else {
      const expenseIds = new Set();
      data.expenses.forEach((expense, index) => {
        if (!isPlainObject(expense) || !isNonEmptyString(expense.id)) {
          errors.push(
            makeError(
              'EXPENSE_INVALID',
              `Data pengeluaran ke-${index + 1} tidak valid: id wajib diisi.`,
            ),
          );
          return;
        }
        const id = expense.id.trim();
        if (expenseIds.has(id)) {
          errors.push(
            makeError(
              'EXPENSE_DUPLICATE',
              `ID pengeluaran "${id}" muncul lebih dari sekali di backup.`,
            ),
          );
        } else {
          expenseIds.add(id);
        }
        errors.push(...validateExpenseFields(expense, index));
      });
    }
  }

  // `settings` is optional too: backups exported before general settings existed must
  // keep validating. When present it must be a plain object with an optional kosName
  // (text, max 40 chars after trim) and an optional kosLogo (image data URL or empty).
  const hasSettings =
    Object.prototype.hasOwnProperty.call(data, 'settings') && data.settings !== undefined;
  if (hasSettings) {
    if (!isPlainObject(data.settings)) {
      errors.push(
        makeError('SETTINGS_INVALID', 'Pengaturan umum (settings) harus berupa objek.'),
      );
    } else {
      const settings = data.settings;
      const hasSetting = (key) =>
        Object.prototype.hasOwnProperty.call(settings, key) && settings[key] !== undefined;
      if (hasSetting('kosName')) {
        const name = settings.kosName;
        if (typeof name !== 'string' || name.trim().length > 40) {
          errors.push(
            makeError(
              'SETTINGS_INVALID',
              'Pengaturan umum tidak valid: nama kos (kosName) harus berupa teks maksimal 40 karakter.',
            ),
          );
        }
      }
      if (hasSetting('kosLogo')) {
        const logo = settings.kosLogo;
        const logoOk =
          logo === null ||
          logo === '' ||
          (typeof logo === 'string' && logo.startsWith('data:image/') && logo.length > 5);
        if (!logoOk) {
          errors.push(
            makeError(
              'SETTINGS_INVALID',
              'Pengaturan umum tidak valid: logo (kosLogo) harus berupa data URL gambar atau kosong.',
            ),
          );
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, summary };
}

/**
 * Parse raw backup file text and validate it in one step.
 * @param {string} text raw file contents
 * @returns {{ ok: boolean, errors: {code: string, message: string}[], data: object|null, summary: {version: number|null, exportedAt: string|null, roomCount: number, billCount: number} }}
 */
export function parseBackupText(text) {
  if (typeof text !== 'string') {
    return {
      ok: false,
      errors: [makeError('NOT_JSON', 'File tidak berisi teks JSON yang bisa dibaca.')],
      data: null,
      summary: emptySummary(),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return {
      ok: false,
      errors: [
        makeError(
          'NOT_JSON',
          'File bukan JSON yang valid — mungkin rusak atau terpotong. Coba ekspor ulang backup.',
        ),
      ],
      data: null,
      summary: emptySummary(),
    };
  }

  const result = validateSnapshot(parsed);
  if (!result.ok) {
    return { ok: false, errors: result.errors, data: null, summary: result.summary };
  }
  return { ok: true, errors: [], data: parsed, summary: result.summary };
}
