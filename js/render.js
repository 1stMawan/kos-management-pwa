import {
  getAllRooms,
  getRoom,
  getBillsForPeriod,
  getAllBills,
  getBillsForRoom,
  getExpensesForPeriod,
  getMeta,
} from './db.js';
import { buildArrears, arrearsLine } from './arrears.js';
import { buildMonthSummary } from './expenses.js';
import {
  formatRupiah,
  monthLabel,
  shortDate,
  parsePeriod,
  periodKey,
  pad2,
  paymentStatus,
  formatPhoneDisplay,
  escapeHtml,
  billId,
  dueDateForPeriod,
  formatPaidDateTime,
  paymentLabel,
} from './utils.js';
import { shellHeader } from './shell.js';
import { readGeneralSettings } from './general-settings.js';
import { PAYMENT_METHODS } from './actions.js';
import {
  ADVANCE_MAX_MONTHS,
  ADVANCE_MIN_MONTHS,
  advanceSummary,
  advanceYearOptions,
  monthName,
  isoDateLocal,
} from './advance-ui.js';
import { buildTodayReminders } from './reminders.js';
import { isRoomVacant, roomDisplayName } from './room-model.js';
import { backupStatus, backupStatusLine } from './export-flow.js';
import { storagePersistLabel, storageUsageLabel } from './storage-info.js';
import { shellStatusLabel } from './sw-status.js';
import {
  backfillOffer,
  markPaidPeriodLabel,
  tagihanRows,
} from './billing-view.js';

// Icon-only sheet close buttons: 44px hit target; -mr-sm keeps the glyph where it was.
const closeBtnCls = '-mr-sm inline-flex w-11 h-11 items-center justify-center rounded';

const badgePaidCls =
  'px-sm py-xs rounded-full bg-surface-container-high text-primary font-label text-label-sm';
const badgeUnpaidCls =
  'px-sm py-xs rounded-full bg-error-container text-on-error-container font-label text-label-sm';
const rowActionCls =
  'inline-flex min-h-[44px] items-center justify-center px-md py-sm rounded font-label text-label-sm transition-colors duration-state-change ease-state-change';

/** One row of the room's "Tagihan" list: month, amount, status badge and its actions. */
function tagihanRowHtml(row) {
  const badge = row.isPaid
    ? `<span class="${badgePaidCls}">Lunas</span>`
    : `<span class="${badgeUnpaidCls}">Belum lunas</span>`;
  const currentChip = row.isCurrent
    ? '<span class="px-sm py-xs rounded-full border border-outline-variant text-on-surface-variant font-label text-label-sm">Bulan ini</span>'
    : '';
  const actions = [];
  if (row.canMarkPaid) {
    actions.push(
      `<button type="button" data-action="mark-paid-bill" data-id="${row.id}" class="${rowActionCls} bg-primary text-on-primary hover:bg-primary-container">Tandai lunas</button>`,
    );
  }
  if (row.canView) {
    actions.push(
      `<button type="button" data-action="view-proof" data-id="${row.id}" class="${rowActionCls} border border-outline-variant text-primary hover:bg-surface-container-high">${row.hasProof ? 'Lihat bukti' : 'Rincian'}</button>`,
    );
  }
  if (row.canUndo) {
    actions.push(
      `<button type="button" data-action="undo-paid-bill" data-id="${row.id}" aria-label="Batalkan status lunas ${escapeHtml(row.label)}" class="${rowActionCls} border border-outline-variant text-on-surface-variant hover:bg-surface-container-high">Batalkan lunas</button>`,
    );
  }
  if (row.canDelete) {
    actions.push(
      `<button type="button" data-action="delete-bill" data-id="${row.id}" aria-label="Hapus tagihan ${escapeHtml(row.label)}" class="${rowActionCls} border border-outline-variant text-error hover:bg-surface-container-high">Hapus</button>`,
    );
  }
  return `<article class="flex flex-col gap-sm p-md rounded bg-surface-container-low border border-outline-variant" data-bill-id="${row.id}">
      <div class="flex items-start justify-between gap-sm">
        <div class="min-w-0">
          <p class="flex flex-wrap items-center gap-sm font-title text-title-md text-on-surface">${escapeHtml(row.label)} ${currentChip}</p>
          <p class="font-mono text-mono-sm text-on-surface-variant tabular-nums">${row.amountLabel}</p>
        </div>
        ${badge}
      </div>
      ${actions.length ? `<div class="flex flex-wrap gap-sm">${actions.join('')}</div>` : ''}
    </article>`;
}

/**
 * Room "Tagihan" section: every stored bill newest first, plus the missing-bill backfill
 * action for a non-vacant room with at least one month without a bill.
 */
function tagihanSectionHtml({ code, room, bills, currentPeriod, today }) {
  const rows = tagihanRows(bills, currentPeriod);
  const offer = backfillOffer({ room, bills, today });
  const backfillBtn = offer.offer
    ? `<button type="button" data-action="open-backfill" data-code="${code}" class="w-full inline-flex min-h-[44px] items-center justify-center gap-sm py-md rounded border border-dashed border-outline-variant text-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-surface-container-high"><span class="material-symbols-outlined text-headline-md" aria-hidden="true">event_repeat</span>Buat tagihan terlewat (${offer.missingCount} bulan)</button>`
    : '';
  const body = rows.length
    ? `<div class="flex flex-col gap-sm">${rows.map(tagihanRowHtml).join('')}</div>`
    : '<p class="font-body text-body-sm text-on-surface-variant">Belum ada tagihan tersimpan.</p>';
  return `<section class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-md" aria-labelledby="tagihan-heading">
        <div class="flex items-center justify-between gap-sm">
          <h2 id="tagihan-heading" class="font-title text-title-md text-on-surface">Tagihan</h2>
          <span class="font-mono text-mono-sm text-on-surface-variant tabular-nums">${rows.length} bulan</span>
        </div>
        ${body}
        ${backfillBtn}
      </section>`;
}

function sortEntries(entries) {
  const priority = { overdue: 0, today: 1, soon: 2, ok: 3, paid: 4, vacant: 5 };
  return [...entries].sort((a, b) => {
    const pa = priority[a.status?.kind] ?? 9;
    const pb = priority[b.status?.kind] ?? 9;
    if (pa !== pb) return pa - pb;
    return a.room.code.localeCompare(b.room.code);
  });
}

function vacantCard(room) {
  return `
    <button type="button" data-action="open-detail" data-code="${room.code}" class="room-card flex items-center justify-between gap-md p-md rounded bg-surface-container-low border border-dashed border-outline-variant transition-colors duration-state-change ease-state-change hover:bg-surface-container text-left w-full">
      <div class="flex items-center gap-md min-w-0">
        <span class="inline-flex items-center justify-center w-10 h-10 shrink-0 rounded-sm bg-surface-container-high font-mono text-mono-md text-on-surface-variant">${room.code}</span>
        <div class="min-w-0">
          <h3 class="font-title text-title-md text-on-surface-variant">Kamar kosong</h3>
          <p class="font-body text-body-sm text-on-surface-variant tabular-nums">Tarif ${formatRupiah(room.rent)} • tempo tgl ${room.dueDay}</p>
        </div>
      </div>
      <span class="shrink-0 px-sm py-xs rounded-full bg-surface-container-high text-on-surface-variant font-label text-label-sm">Kosong</span>
    </button>`;
}

function unpaidCard(entry, bill) {
  const { room, status } = entry;
  const phone = formatPhoneDisplay(room.phone);
  return `
    <article class="room-card flex flex-col gap-md p-lg rounded bg-surface-container border border-outline-variant">
      <header class="flex items-start justify-between gap-sm">
        <button type="button" data-action="open-detail" data-code="${room.code}" class="flex items-center gap-md flex-1 min-w-0 text-left">
          <span class="inline-flex items-center justify-center w-10 h-10 shrink-0 rounded-sm bg-surface-container-high font-mono text-mono-md text-on-surface">${room.code}</span>
          <div class="min-w-0">
            <h3 class="font-title text-title-md text-on-surface">${escapeHtml(room.tenantName)}</h3>
            <p class="font-body text-body-sm text-on-surface-variant tabular-nums">Jatuh tempo Tgl ${room.dueDay} • ${phone}</p>
          </div>
        </button>
        <span class="${status.badgeClass}">${escapeHtml(status.label)}</span>
      </header>
      <div class="flex items-center justify-between gap-sm">
        <span class="font-mono text-mono-md text-on-surface tabular-nums">${formatRupiah(bill.amount)}</span>
        <span class="font-body text-body-sm text-on-surface-variant">${escapeHtml(room.amenities)}</span>
      </div>
      <footer class="flex items-center gap-sm pt-sm border-t border-outline-variant">
        <button type="button" data-action="mark-paid" data-code="${room.code}" class="flex-1 inline-flex items-center justify-center gap-xs px-md py-sm rounded bg-primary text-on-primary font-label text-label-sm transition-colors duration-state-change ease-state-change hover:bg-primary-container">
          <span class="material-symbols-outlined text-body-md" aria-hidden="true">check_circle</span><span>Tandai Lunas</span></button>
        <button type="button" data-action="wa-reminder" data-code="${room.code}" class="inline-flex items-center justify-center gap-xs px-md py-sm rounded bg-surface-container-high text-primary border border-outline-variant font-label text-label-sm transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest"><span class="material-symbols-outlined text-body-md" aria-hidden="true">chat</span> WA</button>
      </footer>
    </article>`;
}

function paidCard(entry, bill) {
  const { room } = entry;
  return `
    <button type="button" data-action="open-detail" data-code="${room.code}" class="room-card flex items-center justify-between gap-md p-md rounded bg-surface-container border border-outline-variant transition-colors duration-state-change ease-state-change hover:bg-surface-container-high text-left w-full">
      <div class="flex items-center gap-md min-w-0">
        <span class="inline-flex items-center justify-center w-10 h-10 shrink-0 rounded-sm bg-surface-container-high font-mono text-mono-md text-primary">${room.code}</span>
        <div class="min-w-0">
          <h3 class="font-title text-title-md text-on-surface">${escapeHtml(room.tenantName)}</h3>
          <p class="font-body text-body-sm text-on-surface-variant tabular-nums">Tgl ${room.dueDay} / bln • ${formatRupiah(bill.amount)}</p>
        </div>
      </div>
      <span class="shrink-0 px-sm py-xs rounded-full bg-surface-container-high text-primary font-label text-label-sm">Lunas</span>
    </button>`;
}

/** One row of the dashboard "Tunggakan" section: opens the room detail. Text only. */
function arrearsRowHtml(room) {
  const { year, monthIndex } = parsePeriod(room.oldestPeriod);
  const periodBit = room.count === 1 ? monthLabel(year, monthIndex) : `${room.count} bulan`;
  return `<button type="button" data-action="open-detail" data-code="${escapeHtml(room.code)}" class="w-full min-h-[44px] flex items-center justify-between gap-sm px-md py-sm rounded bg-surface-container-high border border-outline-variant text-left transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest">
      <span class="font-mono text-mono-md text-primary shrink-0">${escapeHtml(room.code)}</span>
      <span class="flex-1 min-w-0 flex flex-col">
        <span class="font-body text-body-sm text-on-surface truncate">${escapeHtml(room.tenantName)}</span>
        <span class="font-body text-body-sm text-on-surface-variant">${escapeHtml(periodBit)}</span>
      </span>
      <span class="font-mono text-mono-sm text-on-surface tabular-nums shrink-0">${formatRupiah(room.total)}</span>
    </button>`;
}

/** "Tunggakan" section for past-period unpaid bills, or '' when nothing is owed. */
function arrearsSectionHtml(arrears) {
  if (!arrears.ok || arrears.rooms.length === 0) return '';
  const line = arrearsLine(arrears) || '';
  const rows = arrears.rooms.map(arrearsRowHtml).join('');
  return `<section aria-labelledby="arrears-heading" class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-md">
        <div class="flex flex-col gap-xs">
          <h2 id="arrears-heading" class="font-title text-title-md text-on-surface">Tunggakan</h2>
          <p class="font-body text-body-sm text-on-surface-variant tabular-nums">${escapeHtml(line)}</p>
        </div>
        <div class="flex flex-col gap-xs">${rows}</div>
      </section>`;
}

export async function renderDashboard(appEl, state) {
  const now = new Date();
  const period = periodKey(now.getFullYear(), now.getMonth());
  const { year, monthIndex } = parsePeriod(period);
  const [rooms, settings] = await Promise.all([getAllRooms(), readGeneralSettings()]);
  const subtitle = `${rooms.length} Kamar • ${monthLabel(year, monthIndex)}`;
  const bills = await getBillsForPeriod(period);
  // Masuk/Keluar for the current month: income is the same paid-bills rule as `collected`.
  const month = buildMonthSummary({
    bills,
    expenses: await getExpensesForPeriod(period),
    period,
  });
  const allBills = await getAllBills();
  const arrears = buildArrears({ rooms, bills: allBills, currentPeriod: period, today: now });
  const arrearsSection = arrearsSectionHtml(arrears);
  const billMap = Object.fromEntries(bills.map((b) => [b.roomCode, b]));
  const entries = rooms.map((room) => {
    if (isRoomVacant(room)) {
      return { room, bill: null, status: { kind: 'vacant', label: 'Kosong', badgeClass: '' }, due: null };
    }
    const bill = billMap[room.code];
    const due = bill ? new Date(bill.dueDate) : dueDateForPeriod(year, monthIndex, room.dueDay);
    const status = paymentStatus(bill || { status: 'unpaid' }, due, now);
    return { room, bill, status, due };
  });
  // "Pengingat hari ini": unpaid current-period bills that are overdue, due today or
  // due within 3 days. Only stored bill data is used — no bill is created or moved.
  const reminders = buildTodayReminders({ rooms, bills, today: now });
  const reminderRows = reminders
    .map(
      (r) => `<button type="button" data-action="open-detail" data-code="${escapeHtml(r.code)}" class="w-full flex items-center justify-between gap-sm px-md py-sm rounded bg-surface-container-high border border-outline-variant text-left transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest">
          <span class="font-mono text-mono-md text-primary shrink-0">${escapeHtml(r.code)}</span>
          <span class="font-body text-body-sm text-on-surface flex-1 min-w-0 truncate">${escapeHtml(r.tenantName)}</span>
          <span class="font-mono text-mono-sm text-on-surface tabular-nums shrink-0">${formatRupiah(r.amount)}</span>
          <span class="${r.status.badgeClass}">${escapeHtml(r.status.label)}</span>
        </button>`,
    )
    .join('');
  const reminderSection = reminders.length
    ? `<details class="rounded bg-surface-container border border-outline-variant"${reminders.length <= 3 ? ' open' : ''}>
        <summary class="flex items-center justify-between gap-sm px-md py-sm cursor-pointer font-label text-label-lg text-on-surface"><span>Pengingat hari ini</span><span class="font-mono text-mono-sm text-primary tabular-nums">${reminders.length} kamar</span></summary>
        <div class="flex flex-col gap-xs px-md pb-md">${reminderRows}</div>
      </details>`
    : '';
  let paidCount = 0;
  let unpaidCount = 0;
  let vacantCount = 0;
  let collected = 0;
  let remaining = 0;
  let occupiedCount = 0;
  for (const e of entries) {
    if (isRoomVacant(e.room)) {
      vacantCount++;
      continue;
    }
    occupiedCount++;
    if (!e.bill) continue;
    if (e.bill.status === 'paid') {
      paidCount++;
      collected += e.bill.amount;
    } else {
      unpaidCount++;
      remaining += e.bill.amount;
    }
  }
  const cards = sortEntries(entries)
    .filter((e) => {
      if (state.filter === 'vacant') return isRoomVacant(e.room);
      if (isRoomVacant(e.room)) return state.filter === 'all';
      if (!e.bill) return false;
      if (state.filter === 'all') return true;
      return e.bill.status === state.filter;
    })
    .map((e) => {
      if (isRoomVacant(e.room)) return vacantCard(e.room);
      return e.bill.status === 'paid' ? paidCard(e, e.bill) : unpaidCard(e, e.bill);
    })
    .join('');
  let remainingText = 'Semua kamar terisi sudah lunas bulan ini';
  if (unpaidCount > 0) remainingText = `Sisa tagihan ${formatRupiah(remaining)} dari ${unpaidCount} kamar`;
  else if (occupiedCount === 0) remainingText = 'Belum ada penghuni — isi data lewat kamar kosong';
  else if (vacantCount > 0 && paidCount === occupiedCount) {
    remainingText = `${vacantCount} kamar masih kosong`;
  }
  const filterBtn = (f, label) => {
    const active = state.filter === f;
    const cls = active ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant border border-outline-variant hover:bg-surface-container-high';
    return `<button type="button" data-action="set-filter" data-filter="${f}" class="inline-flex min-h-[44px] items-center px-md py-sm rounded-full font-label text-label-sm whitespace-nowrap transition-colors duration-state-change ease-state-change ${cls}">${label}</button>`;
  };
  // Backup health: nudge only when there is no backup yet or the last one is stale.
  const lastExport = await getMeta('lastExportAt');
  const backup = backupStatus(lastExport?.value ?? null, now);
  const backupNudge = backup.stale
    ? `<button type="button" data-action="open-kelola" class="w-full flex items-center justify-between gap-md p-md rounded bg-surface-container border border-outline-variant text-left">
          <span class="flex flex-col gap-xs min-w-0">
            <span class="font-label text-label-sm text-warning">${escapeHtml(backupStatusLine(backup))}</span>
            <span class="font-body text-body-sm text-on-surface-variant">${escapeHtml(backup.nudge || '')}</span>
          </span>
          <span class="material-symbols-outlined text-primary shrink-0" aria-hidden="true">backup</span>
        </button>`
    : '';
  appEl.innerHTML = `
    <div class="min-h-screen w-full max-w-md md:max-w-2xl lg:max-w-3xl mx-auto flex flex-col bg-surface pb-2xl">
      ${shellHeader({ tab: 'kamar', subtitle, kosName: settings.kosName, logo: settings.kosLogo })}
      <main class="flex-1 px-page-margin pt-lg flex flex-col gap-lg">
        ${reminderSection}
        <article class="flex flex-col gap-md p-lg rounded bg-surface-container border border-outline-variant">
          <header class="flex items-center justify-between"><h2 class="font-label text-label-sm text-on-surface-variant">Pemasukan ${monthLabel(year, monthIndex).split(' ')[0]}</h2><span class="font-mono text-mono-sm text-primary tabular-nums">${paidCount}/${occupiedCount || 0} Lunas</span></header>
          <p class="font-display text-display-lg-mobile text-on-surface tabular-nums">${formatRupiah(collected)}</p>
          <p class="font-body text-body-sm text-on-surface-variant">${remainingText}</p>
          <div class="grid grid-cols-2 gap-md">
            <div class="p-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-xs">
              <p class="font-label text-label-sm text-on-surface-variant">Masuk</p>
              <p class="font-mono text-mono-md text-on-surface tabular-nums">${formatRupiah(month.income)}</p>
            </div>
            <div class="p-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-xs">
              <p class="font-label text-label-sm text-on-surface-variant">Keluar</p>
              <p class="font-mono text-mono-md text-on-surface tabular-nums">${formatRupiah(month.expense)}</p>
            </div>
          </div>
          <button type="button" data-action="open-expenses" class="w-full min-h-[44px] inline-flex items-center justify-center px-md py-sm rounded border border-outline-variant bg-surface-container-high text-primary font-label text-label-sm transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest">Lihat pengeluaran</button>
        </article>${backupNudge}${arrearsSection}
        <section class="flex gap-sm overflow-x-auto">${filterBtn('all', `Semua (${rooms.length})`)}${filterBtn('unpaid', `Belum Bayar (${unpaidCount})`)}${filterBtn('paid', `Lunas (${paidCount})`)}${filterBtn('vacant', `Kosong (${vacantCount})`)}</section>
        <section class="flex flex-col gap-md">${cards}</section>
      </main>
    </div>`;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

export async function renderHistory(appEl, state) {
  const now = new Date();
  if (!state.historyPeriod) state.historyPeriod = periodKey(now.getFullYear(), now.getMonth());
  const period = state.historyPeriod;
  const { year, monthIndex } = parsePeriod(period);
  const [periodBills, rooms, settings] = await Promise.all([
    getBillsForPeriod(period),
    getAllRooms(),
    readGeneralSettings(),
  ]);
  const bills = periodBills.filter((b) => b.status === 'paid');
  const roomMap = Object.fromEntries(rooms.map((r) => [r.code, r]));
  const sorted = bills.sort((a, b) => new Date(b.paidAt || b.dueDate) - new Date(a.paidAt || a.dueDate));
  const total = sorted.reduce((s, b) => s + b.amount, 0);
  // quick-jump chips: 6 months ending at the selected month
  const chips = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(year, monthIndex - i, 1);
    chips.push(periodKey(d.getFullYear(), d.getMonth()));
  }
  const list = sorted
    .map((bill) => {
      const room = roomMap[bill.roomCode];
      // Every paid bill must render a row (the header counts every paid bill).
      // Snapshot wins, then the room, then an Indonesian placeholder for legacy
      // bills whose room is now vacant or missing.
      const tenantName =
        (bill.tenantName || '').trim() || (room?.tenantName || '').trim() || roomDisplayName(room);
      const paid = bill.paidAt ? new Date(bill.paidAt) : new Date(bill.dueDate);
      const dateStr = `${paid.getDate()} ${MONTHS_SHORT[paid.getMonth()]}`;
      const hasProof = bill.proofThumb || bill.proofImage;
      const proof = hasProof
        ? `<button type="button" data-action="view-proof" data-id="${bill.id}" class="font-label text-label-sm text-primary">Lihat bukti</button>`
        : `<span class="font-label text-label-sm text-on-surface-variant">${bill.paymentMethod === 'Tunai' ? 'Kwitansi' : escapeHtml(paymentLabel(bill))}</span>`;
      return `<article class="flex items-center justify-between gap-md p-md rounded bg-surface-container border border-outline-variant">
        <div class="flex items-center gap-md min-w-0"><span class="w-10 h-10 rounded-sm bg-surface-container-high font-mono text-mono-md text-primary inline-flex items-center justify-center">${bill.roomCode}</span>
        <div><h3 class="font-title text-title-md">${escapeHtml(tenantName)}</h3><p class="font-body text-body-sm text-on-surface-variant">${dateStr} • ${escapeHtml(paymentLabel(bill))}</p></div></div>
        <div class="text-right"><span class="font-mono text-mono-md tabular-nums">${formatRupiah(bill.amount)}</span><div>${proof}</div></div></article>`;
    })
    .join('');
  appEl.innerHTML = `<div class="min-h-screen w-full max-w-md md:max-w-2xl lg:max-w-3xl mx-auto flex flex-col bg-surface pb-2xl">${shellHeader({ tab: 'riwayat', subtitle: `${settings.roomCount} Kamar • ${monthLabel(year, monthIndex)}`, kosName: settings.kosName, logo: settings.kosLogo })}
    <main class="flex-1 px-page-margin pt-lg flex flex-col gap-lg">
      <section class="flex items-center justify-between gap-md p-md rounded bg-surface-container border border-outline-variant">
        <button type="button" data-action="history-prev" aria-label="Bulan sebelumnya" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest">
          <span class="material-symbols-outlined" aria-hidden="true">chevron_left</span>
        </button>
        <div class="text-center">
          <p class="font-headline text-headline-md text-on-surface">${monthLabel(year, monthIndex)}</p>
          <p class="font-body text-body-sm text-on-surface-variant">${sorted.length} transaksi lunas • ${formatRupiah(total)}</p>
        </div>
        <button type="button" data-action="history-next" aria-label="Bulan berikutnya" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest">
          <span class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
        </button>
      </section>
      <section class="flex gap-sm overflow-x-auto pb-xs">
        ${chips
          .map((p) => {
            const pr = parsePeriod(p);
            const active = p === period;
            return `<button type="button" data-action="set-history-period" data-period="${p}" class="inline-flex min-h-[44px] items-center px-md py-sm rounded-full font-label text-label-sm whitespace-nowrap transition-colors duration-state-change ease-state-change ${active ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant border border-outline-variant hover:bg-surface-container-high'}">${monthLabel(pr.year, pr.monthIndex)}</button>`;
          })
          .join('')}
      </section>
      <section class="flex flex-col gap-md">${list || '<p class="text-on-surface-variant font-body text-body-md">Belum ada pembayaran bulan ini.</p>'}</section>
    </main></div>`;
}

/** Local calendar date as `YYYY-MM-DD` (the value a `<input type="date">` expects). */
export function todayLocalDate(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** Expense date as the short `d MMM` label used elsewhere (local calendar day). */
function expenseDateLabel(expense) {
  const d = new Date(expense.date);
  if (Number.isNaN(d.getTime())) return '';
  return shortDate(d.getFullYear(), d.getMonth(), d.getDate());
}

/** One row of the Pengeluaran list: note (or placeholder), date, amount and Hapus. */
function expenseRowHtml(expense) {
  const amountLabel = formatRupiah(expense.amount);
  return `<article class="flex items-center justify-between gap-md p-md rounded bg-surface-container border border-outline-variant" data-expense-id="${escapeHtml(expense.id)}">
      <div class="min-w-0 flex flex-col gap-xs">
        <p class="font-body text-body-md text-on-surface break-words">${escapeHtml(expense.note || 'Tanpa catatan')}</p>
        <p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(expenseDateLabel(expense))}</p>
      </div>
      <div class="flex flex-col items-end gap-xs shrink-0">
        <span class="font-mono text-mono-md text-on-surface tabular-nums">${amountLabel}</span>
        <button type="button" data-action="delete-expense" data-id="${escapeHtml(expense.id)}" aria-label="Hapus pengeluaran ${escapeHtml(expense.note || amountLabel)}" class="${rowActionCls} border border-outline-variant text-error hover:bg-surface-container-high">Hapus</button>
      </div>
    </article>`;
}

/**
 * Pengeluaran screen: month navigation, the Masuk/Keluar figures for that month,
 * the month's expense list (newest date first) and the add/delete actions.
 */
export async function renderExpenses(appEl, state) {
  const now = new Date();
  if (!state.expensePeriod) state.expensePeriod = periodKey(now.getFullYear(), now.getMonth());
  const period = state.expensePeriod;
  const { year, monthIndex } = parsePeriod(period);
  const bills = await getBillsForPeriod(period);
  const expenses = await getExpensesForPeriod(period);
  const month = buildMonthSummary({ bills, expenses, period });
  const sorted = [...expenses].sort((a, b) => {
    const ta = Date.parse(a.date);
    const tb = Date.parse(b.date);
    const da = Number.isNaN(ta) ? 0 : ta;
    const db = Number.isNaN(tb) ? 0 : tb;
    if (da !== db) return db - da; // newest date first
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
  const list = sorted.map(expenseRowHtml).join('');
  appEl.innerHTML = `<div class="min-h-screen w-full max-w-md md:max-w-2xl lg:max-w-3xl mx-auto flex flex-col bg-surface pb-2xl">
    <header class="sticky top-0 z-20 bg-surface border-b border-outline-variant px-page-margin py-md flex items-center gap-md safe-top">
      <button type="button" data-action="go-kamar" aria-label="Kembali" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span></button>
      <div><h1 class="font-headline text-headline-md text-on-surface">Pengeluaran</h1><p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(monthLabel(year, monthIndex))}</p></div>
    </header>
    <main class="flex-1 px-page-margin pt-lg flex flex-col gap-lg">
      <section class="flex items-center justify-between gap-md p-md rounded bg-surface-container border border-outline-variant">
        <button type="button" data-action="expense-month-prev" aria-label="Bulan sebelumnya" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest">
          <span class="material-symbols-outlined" aria-hidden="true">chevron_left</span>
        </button>
        <p class="font-body text-body-sm text-on-surface-variant text-center tabular-nums">${month.expenseCount} pengeluaran</p>
        <button type="button" data-action="expense-month-next" aria-label="Bulan berikutnya" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest">
          <span class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
        </button>
      </section>
      <article class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-md">
        <div class="grid grid-cols-2 gap-md">
          <div class="p-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-xs">
            <p class="font-label text-label-sm text-on-surface-variant">Masuk</p>
            <p class="font-mono text-mono-md text-on-surface tabular-nums">${escapeHtml(month.incomeLabel)}</p>
          </div>
          <div class="p-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-xs">
            <p class="font-label text-label-sm text-on-surface-variant">Keluar</p>
            <p class="font-mono text-mono-md text-on-surface tabular-nums">${escapeHtml(month.expenseLabel)}</p>
          </div>
        </div>
        <button type="button" data-action="open-expense-form" class="w-full min-h-[44px] inline-flex items-center justify-center px-md py-sm rounded bg-primary text-on-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-primary-container">Tambah pengeluaran</button>
      </article>
      <section class="flex flex-col gap-md">${list || '<p class="font-body text-body-md text-on-surface-variant">Belum ada pengeluaran bulan ini</p>'}</section>
    </main></div>`;
}

export async function renderDetail(appEl, code) {
  const room = await getRoom(code);
  if (!room) { appEl.innerHTML = ''; return false; }
  if (isRoomVacant(room)) {
    const vacantNow = new Date();
    const vacantPeriod = periodKey(vacantNow.getFullYear(), vacantNow.getMonth());
    const storedBills = await getBillsForRoom(code);
    appEl.innerHTML = `<div class="min-h-screen w-full max-w-md md:max-w-2xl lg:max-w-3xl mx-auto flex flex-col bg-surface pb-2xl">
    <header class="sticky top-0 z-20 bg-surface border-b border-outline-variant px-page-margin py-md flex justify-between safe-top">
      <div class="flex items-center gap-md"><button type="button" data-action="go-kamar" aria-label="Kembali" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span></button>
      <div><h1 class="font-headline text-headline-md">Kamar ${code}</h1><p class="font-body text-body-sm text-on-surface-variant">Belum ada penghuni</p></div></div>
      <button type="button" data-action="open-edit" data-code="${code}" class="px-md py-sm rounded border border-outline-variant bg-surface-container-high font-label text-label-sm">Atur</button></header>
    <main class="flex-1 px-page-margin pt-lg flex flex-col gap-lg">
      <article class="p-lg rounded bg-surface-container-low border border-dashed border-outline-variant flex flex-col gap-md">
        <span class="px-sm py-xs rounded-full bg-surface-container-high text-on-surface-variant font-label text-label-sm w-fit">Kosong</span>
        <p class="font-body text-body-md text-on-surface-variant">Isi nama penghuni, WhatsApp, dan tarif sewa. Tagihan bulan ini dibuat otomatis setelah kamar terisi.</p>
        <div class="flex justify-between"><span class="text-on-surface-variant">Tarif saat ini</span><span class="font-mono text-mono-md">${formatRupiah(room.rent)} / bln</span></div>
        <div class="flex justify-between"><span class="text-on-surface-variant">Jatuh tempo</span><span class="font-mono text-mono-md">Tgl ${room.dueDay} tiap bulan</span></div>
        <p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(room.amenities)}</p>
        <button type="button" data-action="open-edit" data-code="${code}" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Isi data penghuni</button>
      </article>
      ${storedBills.length ? tagihanSectionHtml({ code, room, bills: storedBills, currentPeriod: vacantPeriod, today: vacantNow }) : ''}
    </main></div>`;
    return true;
  }
  const now = new Date();
  const period = periodKey(now.getFullYear(), now.getMonth());
  const bills = await getBillsForRoom(code);
  const bill = bills.find((b) => b.id === billId(code, period));
  const due = bill ? new Date(bill.dueDate) : dueDateForPeriod(now.getFullYear(), now.getMonth(), room.dueDay);
  const status = paymentStatus(bill || { status: 'unpaid' }, due, now);
  const { year, monthIndex } = parsePeriod(period);
  const nextM = monthIndex === 11 ? 0 : monthIndex + 1;
  const nextY = monthIndex === 11 ? year + 1 : year;
  const occ = [room.occupation, room.area].filter(Boolean).join(' • ');
  appEl.innerHTML = `<div class="min-h-screen w-full max-w-md md:max-w-2xl lg:max-w-3xl mx-auto flex flex-col bg-surface pb-2xl">
    <header class="sticky top-0 z-20 bg-surface border-b border-outline-variant px-page-margin py-md flex justify-between safe-top">
      <div class="flex items-center gap-md"><button type="button" data-action="go-kamar" aria-label="Kembali" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span></button>
      <div><h1 class="font-headline text-headline-md">Kamar ${code}</h1><p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(room.amenities)}</p></div></div>
      <button type="button" data-action="open-edit" data-code="${code}" class="px-md py-sm rounded border border-outline-variant bg-surface-container-high font-label text-label-sm">Edit</button></header>
    <main class="flex-1 px-page-margin pt-lg flex flex-col gap-lg">
      <article class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-md">
        <div class="flex justify-between"><div><p class="font-label text-label-sm text-on-surface-variant">Tagihan ${monthLabel(year, monthIndex)}</p><p class="font-display text-display-lg-mobile tabular-nums">${formatRupiah(bill?.amount ?? room.rent)}</p></div><span class="${status.badgeClass}">${status.label}</span></div>
        <p class="font-body text-body-sm text-on-surface-variant">Jatuh tempo setiap tanggal ${room.dueDay} • Periode ${escapeHtml(monthLabel(year, monthIndex))}</p>
        ${bill?.status === 'paid' ? `<p class="font-body text-body-sm text-on-surface-variant">Dibayar ${escapeHtml(formatPaidDateTime(bill.paidAt))}<br/>${escapeHtml(paymentLabel(bill))}</p>${bill.proofThumb || bill.proofImage ? `<button type="button" data-action="view-proof" data-id="${bill.id}" class="w-full py-sm rounded border border-outline-variant text-primary font-label text-label-sm transition-colors duration-state-change ease-state-change hover:bg-surface-container-high">Lihat bukti transfer</button>` : `<button type="button" data-action="attach-proof" data-id="${bill.id}" class="w-full py-sm rounded border border-outline-variant text-primary font-label text-label-sm transition-colors duration-state-change ease-state-change hover:bg-surface-container-high">Lampirkan bukti transfer</button>`}<button type="button" data-action="attach-proof" data-id="${bill.id}" class="w-full py-sm rounded border border-dashed border-outline-variant text-on-surface-variant font-label text-label-sm transition-colors duration-state-change ease-state-change hover:bg-surface-container-low">Ubah bukti / referensi</button><button type="button" data-action="undo-paid" data-code="${code}" class="w-full py-md rounded border border-outline-variant text-on-surface-variant font-label text-label-sm transition-colors duration-state-change ease-state-change hover:bg-surface-container-low">Batalkan status lunas</button>` : `<button type="button" data-action="mark-paid" data-code="${code}" class="w-full inline-flex items-center justify-center gap-sm py-md rounded bg-primary text-on-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-primary-container"><span class="material-symbols-outlined text-headline-md" aria-hidden="true">check_circle</span>Tandai Lunas Sekarang</button>`}
        <button type="button" data-action="wa-reminder" data-code="${code}" class="w-full inline-flex items-center justify-center gap-sm py-md rounded border border-outline-variant bg-surface-container-high text-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest"><span class="material-symbols-outlined text-headline-md" aria-hidden="true">chat</span>Kirim Pengingat WhatsApp</button>
        <button type="button" data-action="open-advance" data-code="${code}" class="w-full min-h-[44px] inline-flex items-center justify-center gap-sm py-md rounded border border-outline-variant bg-surface-container-high text-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest"><span class="material-symbols-outlined text-headline-md" aria-hidden="true">payments</span>Bayar lanjut</button>
      </article>
      <section class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-md">
        <div class="flex justify-between gap-md pb-md border-b border-outline-variant">
          <div><p class="font-title text-title-md">${escapeHtml(room.tenantName)}</p><p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(occ)}</p></div>
          ${room.moveInDate ? `<span class="font-mono text-mono-sm text-primary tabular-nums shrink-0">Masuk ${escapeHtml(room.moveInDate)}</span>` : ''}
        </div>
        <div class="flex justify-between"><span class="font-body text-body-sm text-on-surface-variant">WhatsApp</span><span class="font-mono text-mono-md tabular-nums">${formatPhoneDisplay(room.phone)}</span></div>
        <div class="flex justify-between"><span class="font-body text-body-sm text-on-surface-variant">Tarif kamar</span><span class="font-mono text-mono-md tabular-nums">${formatRupiah(room.rent)} / bln</span></div>
        ${room.emergencyName ? `<div class="flex justify-between gap-sm"><span class="font-body text-body-sm text-on-surface-variant">Kontak darurat</span><span class="font-body text-body-sm">${escapeHtml(room.emergencyName)}${room.emergencyPhone ? ` • ${formatPhoneDisplay(room.emergencyPhone)}` : ''}</span></div>` : ''}
      </section>
      ${tagihanSectionHtml({ code, room, bills, currentPeriod: period, today: now })}
    </main></div>`;
  return true;
}

const inputCls = 'w-full px-md py-md rounded bg-surface-container-low text-on-surface border border-outline-variant font-body text-body-md focus:border-primary';

export async function renderEdit(appEl, code) {
  const room = await getRoom(code);
  if (!room) { appEl.innerHTML = ''; return false; }
  appEl.innerHTML = `<div class="min-h-screen w-full max-w-md md:max-w-2xl lg:max-w-3xl mx-auto flex flex-col bg-surface pb-2xl">
    <header class="sticky top-0 z-20 bg-surface border-b border-outline-variant px-page-margin py-md flex items-center gap-md safe-top">
      <button type="button" data-action="open-detail" data-code="${code}" aria-label="Kembali" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span></button>
      <div><h1 class="font-headline text-headline-md">Edit Kamar ${code}</h1><p class="font-body text-body-sm text-on-surface-variant">Data penghuni, tarif & jatuh tempo</p></div></header>
    <main class="flex-1 px-page-margin pt-lg pb-2xl flex flex-col gap-xl">
      <form id="edit-form" data-code="${code}" class="flex flex-col gap-xl">
        <label class="flex items-center gap-md p-md rounded bg-surface-container-low border border-outline-variant">
          <input type="checkbox" name="vacant" ${isRoomVacant(room) ? "checked" : ""} class="w-5 h-5 rounded border-outline-variant" />
          <span class="font-label text-label-sm">Kamar kosong (belum ada penghuni)</span>
        </label>
        <section class="flex flex-col gap-md">
          <h2 class="font-title text-title-md text-on-surface">Info penghuni</h2>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Nama lengkap penghuni</span>
            <input name="tenantName" value="${escapeHtml(room.tenantName)}" class="${inputCls}" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Nomor WhatsApp</span>
            <input name="phone" type="tel" inputmode="tel" value="${escapeHtml(room.phone)}" class="${inputCls} font-mono text-mono-md" />
            <span class="font-body text-body-sm text-on-surface-variant">Untuk tombol pengingat tagihan WA</span></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Pekerjaan</span>
            <input name="occupation" value="${escapeHtml(room.occupation || '')}" class="${inputCls}" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Kampus / kantor</span>
            <input name="area" value="${escapeHtml(room.area || '')}" class="${inputCls}" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Tanggal mulai ngekos</span>
            <input name="moveInDate" type="date" value="${escapeHtml(room.moveInDate || '')}" class="${inputCls} font-mono" /></label>
        </section>
        <section class="flex flex-col gap-md">
          <h2 class="font-title text-title-md text-on-surface">Kontak darurat</h2>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Nama kontak</span>
            <input name="emergencyName" value="${escapeHtml(room.emergencyName || '')}" class="${inputCls}" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Nomor telepon</span>
            <input name="emergencyPhone" type="tel" value="${escapeHtml(room.emergencyPhone || '')}" class="${inputCls} font-mono" /></label>
        </section>
        <section class="flex flex-col gap-md">
          <h2 class="font-title text-title-md text-on-surface">Tarif & jatuh tempo</h2>
          <div class="grid grid-cols-2 gap-md">
            <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Harga / bulan (Rp)</span>
              <input name="rent" type="number" min="0" step="50000" value="${room.rent}" class="${inputCls} font-mono tabular-nums" required /></label>
            <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Tgl jatuh tempo</span>
              <input name="dueDay" type="number" min="1" max="31" value="${room.dueDay}" class="${inputCls} font-mono tabular-nums" required /></label>
          </div>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Fasilitas kamar</span>
            <input name="amenities" value="${escapeHtml(room.amenities)}" class="${inputCls}" /></label>
        </section>
        <button type="submit" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Simpan perubahan</button>
      </form>
    </main></div>`;
  return true;
}

export async function renderKelola(appEl, shellStatus = null, storage = null) {
  const [rooms, settings] = await Promise.all([getAllRooms(), readGeneralSettings()]);
  const lastExport = await getMeta('lastExportAt');
  const backup = backupStatus(lastExport?.value ?? null, new Date());
  const usageLabel = storageUsageLabel(storage);
  const persistLabel = storagePersistLabel(storage);
  const storageNote = usageLabel
    ? `Terpakai: ${escapeHtml(usageLabel)}`
    : 'Perkiraan pemakaian tidak tersedia di browser ini';
  // Logo slots are fixed boxes: 48×48 preview with object-cover, never the natural image size.
  const logoPreview = settings.kosLogo
    ? `<div class="w-12 h-12 rounded overflow-hidden border border-outline-variant shrink-0"><img src="${escapeHtml(settings.kosLogo)}" alt="Logo kos" class="w-12 h-12 object-cover" /></div>`
    : '<div class="w-12 h-12 rounded overflow-hidden border border-outline-variant shrink-0 bg-surface-container-high flex items-center justify-center"><span class="material-symbols-outlined text-on-surface-variant" aria-hidden="true">image</span></div>';
  const clearLogoBtn = settings.kosLogo
    ? '<button type="button" data-action="clear-logo" class="w-full py-md rounded border border-outline-variant text-warning font-label text-label-lg">Hapus logo</button>'
    : '';
  appEl.innerHTML = `<div class="min-h-screen w-full max-w-md md:max-w-2xl lg:max-w-3xl mx-auto flex flex-col bg-surface pb-2xl">
    <header class="sticky top-0 z-20 bg-surface border-b border-outline-variant px-page-margin py-md flex items-center gap-md safe-top"><button type="button" data-action="go-kamar" aria-label="Kembali" class="w-11 h-11 rounded bg-surface-container-high border border-outline-variant inline-flex items-center justify-center"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span></button><h1 class="font-headline text-headline-md">Pengaturan</h1></header>
    <main class="flex-1 px-page-margin pt-lg flex flex-col gap-lg">
      <section class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-md" aria-labelledby="general-settings-heading">
        <h2 id="general-settings-heading" class="font-title text-title-md text-on-surface">Pengaturan umum</h2>
        <form id="kos-name-form" class="flex flex-col gap-sm" onsubmit="return false">
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Nama kos</span>
            <input name="kosName" maxlength="40" value="${escapeHtml(settings.kosName)}" placeholder="Kosku" class="${inputCls}" /></label>
          <p class="font-body text-body-sm text-on-surface-variant">Maksimal 40 karakter. Kosongkan untuk tampil sebagai "Kosku".</p>
          <button type="submit" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Simpan nama kos</button>
        </form>
        <form id="room-count-form" class="flex flex-col gap-sm" onsubmit="return false">
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Jumlah kamar</span>
            <input name="roomCount" type="number" min="1" max="99" step="1" value="${settings.roomCount}" class="${inputCls} font-mono tabular-nums" /></label>
          <p class="font-body text-body-sm text-on-surface-variant">1–99 kamar. Menambah membuat kamar kosong K{nn}; mengurangi hanya menghapus kamar kosong tanpa riwayat tagihan.</p>
          <button type="submit" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Simpan jumlah kamar</button>
        </form>
        <div class="flex flex-col gap-sm">
          <p class="font-label text-label-sm text-on-surface-variant">Logo kos</p>
          <div class="flex items-start gap-md">
            ${logoPreview}
            <div class="flex flex-col gap-sm flex-1 min-w-0">
              <label class="w-full py-md rounded border border-outline-variant bg-surface-container-high text-center font-label text-label-lg cursor-pointer">Pilih logo<input type="file" accept="image/*" data-action="logo-file" class="hidden" /></label>
              <p class="font-body text-body-sm text-on-surface-variant">Gambar JPG/PNG maksimal 5 MB — otomatis diperkecil ke 512×512.</p>
            </div>
          </div>
          ${clearLogoBtn}
        </div>
      </section>
      <section class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-sm">
        <p class="font-body text-body-sm text-on-surface-variant">Backup JSON ke Files/iCloud. Saat tandai lunas, foto bukti tersimpan di HP (IndexedDB).</p>
        <p class="font-body text-body-sm ${backup.stale ? 'text-warning' : 'text-on-surface-variant'}">${escapeHtml(backupStatusLine(backup))}</p>
        ${backup.nudge ? `<p class="font-body text-body-sm text-warning">${escapeHtml(backup.nudge)}</p>` : ''}
        <button type="button" data-action="export-data" data-mode="compact" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Ekspor ringkas</button>
        <p class="font-body text-body-sm text-on-surface-variant">Ringkas tanpa foto penuh — lebih kecil, mudah disimpan. Foto kecil bukti tetap ikut.</p>
        <button type="button" data-action="export-data" data-mode="full" class="w-full py-md rounded border border-outline-variant bg-surface-container-high text-on-surface font-label text-label-lg">Ekspor lengkap</button>
        <p class="font-body text-body-sm text-on-surface-variant">Lengkap dengan semua foto bukti — file lebih besar.</p>
        <label class="w-full py-md rounded border border-outline-variant bg-surface-container-high text-center font-label text-label-lg cursor-pointer">Impor Backup<input type="file" accept=".json,application/json" data-action="import-file" class="hidden" /></label>
        <button type="button" data-action="reset-empty-rooms" class="w-full py-md rounded border border-outline-variant text-warning font-label text-label-lg">Reset ke 10 kamar kosong</button>
        <p class="font-body text-body-sm text-on-surface-variant">Hapus data demo/tagihan lama di HP ini (ekspor backup dulu kalau perlu).</p>
      </section>
      <section class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-xs">
        <h2 class="font-title text-title-md text-on-surface">Penyimpanan HP</h2>
        <p class="font-body text-body-sm text-on-surface-variant">${storageNote}</p>
        ${persistLabel ? `<p class="font-body text-body-sm ${storage?.persisted === true ? 'text-on-surface-variant' : 'text-warning'}">${escapeHtml(persistLabel)}</p>` : ''}
      </section>
      <section class="flex flex-col gap-md">${rooms.map((r) => `<button type="button" data-action="open-edit" data-code="${r.code}" class="flex justify-between p-md rounded bg-surface-container border border-outline-variant text-left"><span class="font-mono text-primary">${r.code}</span><span class="font-title text-title-md flex-1 mx-md">${escapeHtml(roomDisplayName(r))}</span><span class="font-mono text-mono-sm">${formatRupiah(r.rent)}</span></button>`).join('')}</section>
      <section class="p-lg rounded bg-surface-container border border-outline-variant flex flex-col gap-xs">
        <h2 class="font-title text-title-md text-on-surface">Aplikasi offline</h2>
        <p class="font-body text-body-sm ${shellStatus && !shellStatus.ok ? 'text-warning' : 'text-on-surface-variant'}">${escapeHtml(shellStatusLabel(shellStatus))}</p>
      </section>
    </main></div>`;
}

/**
 * Value for the "Tanggal bayar" `<input type="date">`: local YYYY-MM-DD, because a browser
 * discards any other format (the sheet carries the stored ISO timestamp verbatim).
 * Empty/null and unparseable values render as an empty field.
 */
function paidAtInputValue(value) {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : isoDateLocal(date);
}

export function renderOverlay(overlayEl, state) {
  let html = '';
  if (state.markPaid) {
    const m = state.markPaid;
    const methods = PAYMENT_METHODS.map(
      (opt) => `<option value="${escapeHtml(opt)}" ${m.method === opt ? 'selected' : ''}>${escapeHtml(opt)}</option>`,
    ).join('');
    const preview = m.preview
      ? `<img src="${m.preview}" alt="Pratinjau bukti" class="w-full max-h-40 object-cover rounded-sm border border-outline-variant" />`
      : `<p class="font-body text-body-sm text-on-surface-variant">Opsional — ambil screenshot transfer dari galeri.</p>`;
    html += `<div class="fixed inset-0 z-30 flex items-end justify-center bg-scrim/70 p-page-margin safe-bottom" data-backdrop="1" data-action="close-mark-paid">
      <div class="w-full max-w-md rounded-xl bg-surface-container-high border border-outline-variant p-lg flex flex-col gap-md" onclick="event.stopPropagation()">
        <div class="flex justify-between items-center"><h2 class="font-headline text-headline-md">Tandai lunas</h2><button type="button" data-action="close-mark-paid" aria-label="Tutup" class="${closeBtnCls}"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>
        <p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(m.tenantName)} • ${m.code}</p>
        <p class="font-label text-label-sm text-on-surface-variant">${escapeHtml(markPaidPeriodLabel(m))}</p>
        <p class="font-display text-display-lg-mobile tabular-nums">${formatRupiah(m.amount)}</p>
        <form id="mark-paid-form" class="flex flex-col gap-md" onsubmit="return false">
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Tanggal bayar</span>
            <input type="date" name="paidAt" value="${escapeHtml(paidAtInputValue(m.paidAt))}" class="${inputCls} font-mono" />
            <span class="font-body text-body-sm text-on-surface-variant">Kosongkan untuk tanggal hari ini</span></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Cara bayar</span>
            <select name="paymentMethod" class="${inputCls}">${methods}</select></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Referensi (opsional)</span>
            <input name="paymentRef" value="${escapeHtml(m.paymentRef || '')}" placeholder="#TRX-88412" class="${inputCls} font-mono" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Foto bukti transfer</span>
            ${preview}
            <input type="file" accept="image/*" data-action="proof-file" class="font-body text-body-sm text-primary" /></label>
          <button type="button" data-action="confirm-mark-paid" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Simpan & tandai lunas</button>
        </form>
      </div></div>`;
  }
  if (state.backfill) {
    const b = state.backfill;
    const options = (b.options || [])
      .map((p) => {
        const pr = parsePeriod(p);
        return `<option value="${p}" ${p === b.startPeriod ? 'selected' : ''}>${monthLabel(pr.year, pr.monthIndex)}</option>`;
      })
      .join('');
    const endOptions = (b.options || [])
      .map((p) => {
        const pr = parsePeriod(p);
        return `<option value="${p}" ${p === b.endPeriod ? 'selected' : ''}>${monthLabel(pr.year, pr.monthIndex)}</option>`;
      })
      .join('');
    let previewHtml = '';
    if (b.preview && !b.preview.ok) {
      previewHtml = `<p class="font-body text-body-sm text-error" role="alert">${escapeHtml(b.preview.error || 'Rentang tidak valid')}</p>`;
    } else if (b.preview && b.preview.missing.length === 0) {
      previewHtml = `<p class="font-body text-body-sm text-on-surface-variant">Semua bulan di rentang ini sudah punya tagihan.</p>`;
    } else if (b.preview) {
      previewHtml = `<div class="flex flex-col gap-xs">
          <p class="font-label text-label-sm text-on-surface-variant">Tagihan yang akan dibuat (${b.preview.missing.length})</p>
          <ul class="flex flex-col gap-xs">${b.preview.missing
            .map(
              (row) =>
                `<li class="flex justify-between gap-sm font-body text-body-md"><span>${escapeHtml(row.label)}</span><span class="font-mono text-mono-sm tabular-nums">${row.amountLabel}</span></li>`,
            )
            .join('')}</ul>
          <div class="flex justify-between gap-sm pt-sm border-t border-outline-variant"><span class="font-label text-label-sm">Total</span><span class="font-mono text-mono-md tabular-nums">${b.preview.totalLabel}</span></div>
        </div>`;
    }
    const missingCount = b.preview?.ok ? b.preview.missing.length : 0;
    const canConfirm = !b.running && missingCount > 0;
    const confirmLabel = b.running ? 'Menyimpan…' : missingCount > 0 ? `Buat ${missingCount} tagihan` : 'Buat tagihan';
    html += `<div class="fixed inset-0 z-30 flex items-end justify-center bg-scrim/70 p-page-margin safe-bottom" data-backdrop="1" data-action="close-backfill">
      <div class="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl bg-surface-container-high border border-outline-variant p-lg flex flex-col gap-md" onclick="event.stopPropagation()">
        <div class="flex justify-between items-center"><h2 class="font-headline text-headline-md">Buat tagihan terlewat</h2><button type="button" data-action="close-backfill" aria-label="Tutup" class="${closeBtnCls}"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>
        <p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(b.tenantName)} • ${escapeHtml(b.code)}</p>
        <div class="grid grid-cols-2 gap-md">
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Mulai bulan</span>
            <select name="startPeriod" data-action="backfill-range" ${b.running ? 'disabled' : ''} class="${inputCls}">${options}</select></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Sampai bulan</span>
            <select name="endPeriod" data-action="backfill-range" ${b.running ? 'disabled' : ''} class="${inputCls}">${endOptions}</select></label>
        </div>
        <div class="p-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-sm">${previewHtml}</div>
        <p class="font-body text-body-sm text-on-surface-variant">Bulan yang sudah punya tagihan akan dilewati.</p>
        ${b.error ? `<p class="font-body text-body-sm text-error" role="alert">${escapeHtml(b.error)}</p>` : ''}
        <button type="button" data-action="confirm-backfill" ${canConfirm ? '' : 'disabled'} class="w-full min-h-[44px] py-md rounded bg-primary text-on-primary font-label text-label-lg transition-colors duration-state-change ease-state-change ${canConfirm ? 'hover:bg-primary-container' : 'opacity-50'}">${confirmLabel}</button>
        <button type="button" data-action="close-backfill" ${b.running ? 'disabled' : ''} class="w-full min-h-[44px] py-md rounded border border-outline-variant text-on-surface-variant font-label text-label-lg">Batal</button>
      </div></div>`;
  }
  if (state.attachProof) {
    const m = state.attachProof;
    const methods = PAYMENT_METHODS.map(
      (opt) => `<option value="${escapeHtml(opt)}" ${m.method === opt ? 'selected' : ''}>${escapeHtml(opt)}</option>`,
    ).join('');
    const preview = m.preview
      ? `<img src="${m.preview}" alt="Pratinjau bukti" class="w-full max-h-40 object-cover rounded-sm border border-outline-variant" />`
      : `<p class="font-body text-body-sm text-on-surface-variant">Tambah atau ganti foto bukti dari galeri.</p>`;
    html += `<div class="fixed inset-0 z-30 flex items-end justify-center bg-scrim/70 p-page-margin safe-bottom" data-backdrop="1" data-action="close-attach-proof">
      <div class="w-full max-w-md rounded-xl bg-surface-container-high border border-outline-variant p-lg flex flex-col gap-md" onclick="event.stopPropagation()">
        <div class="flex justify-between items-center"><h2 class="font-headline text-headline-md">Simpan bukti</h2><button type="button" data-action="close-attach-proof" aria-label="Tutup" class="${closeBtnCls}"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>
        <p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(m.tenantName)} • ${m.code}</p>
        <p class="font-display text-display-lg-mobile tabular-nums">${formatRupiah(m.amount)}</p>
        <form id="attach-proof-form" class="flex flex-col gap-md" onsubmit="return false">
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Tanggal bayar</span>
            <input type="date" name="paidAt" value="${escapeHtml(paidAtInputValue(m.paidAt))}" class="${inputCls} font-mono" />
            <span class="font-body text-body-sm text-on-surface-variant">Kosongkan untuk mempertahankan tanggal tercatat</span></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Cara bayar</span>
            <select name="paymentMethod" class="${inputCls}">${methods}</select></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Referensi (opsional)</span>
            <input name="paymentRef" value="${escapeHtml(m.paymentRef || '')}" placeholder="#TRX-88412" class="${inputCls} font-mono" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Foto bukti</span>
            ${preview}
            <input type="file" accept="image/*" data-action="proof-file" class="font-body text-body-sm text-primary" /></label>
          <button type="button" data-action="confirm-attach-proof" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Simpan</button>
        </form>
      </div></div>`;
  }
  if (state.advance) {
    const s = state.advance;
    const f = s.form;
    const summary = advanceSummary({ room: s.room, bills: s.bills, form: f });
    const monthOpts = [];
    for (let m = ADVANCE_MIN_MONTHS; m <= ADVANCE_MAX_MONTHS; m += 1) {
      monthOpts.push(`<option value="${m}" ${f.months === m ? 'selected' : ''}>${m} bulan</option>`);
    }
    const { year: startYear, monthIndex: startMonthIndex } = parsePeriod(f.startPeriod);
    const startMonthOpts = Array.from(
      { length: 12 },
      (_, i) => `<option value="${i + 1}" ${startMonthIndex === i ? 'selected' : ''}>${escapeHtml(monthName(i))}</option>`,
    ).join('');
    const startYearOpts = advanceYearOptions(f.startPeriod)
      .map((y) => `<option value="${y}" ${startYear === y ? 'selected' : ''}>${y}</option>`)
      .join('');
    const methodOpts = PAYMENT_METHODS.map(
      (opt) => `<option value="${escapeHtml(opt)}" ${f.method === opt ? 'selected' : ''}>${escapeHtml(opt)}</option>`,
    ).join('');
    const preview = f.preview
      ? `<img src="${f.preview}" alt="Pratinjau bukti" class="w-full max-h-40 object-cover rounded-sm border border-outline-variant" />`
      : `<p class="font-body text-body-sm text-on-surface-variant">Opsional — satu foto bukti untuk semua bulan yang dibayar.</p>`;
    const rows = summary.rows
      .map(
        (r) =>
          `<div class="flex justify-between gap-sm"><span class="font-body text-body-sm text-on-surface">${escapeHtml(r.label)}</span><span class="font-body text-body-sm text-on-surface-variant text-right">${escapeHtml(r.statusText)}</span></div>`,
      )
      .join('');
    const warningLines = (summary.notice ? [summary.notice] : summary.warnings)
      .map((w) => `<p class="font-body text-body-sm text-warning">${escapeHtml(w)}</p>`)
      .join('');
    const errorText = s.error || summary.error;
    const totals = summary.allPaid
      ? ''
      : `<div class="flex justify-between gap-sm"><span class="font-body text-body-sm text-on-surface-variant">Periode</span><span class="font-body text-body-sm text-on-surface text-right">${escapeHtml(summary.periodLabel)}</span></div>
          <div class="flex justify-between gap-sm"><span class="font-body text-body-sm text-on-surface-variant">Total dicatat</span><span class="font-mono text-mono-md text-on-surface tabular-nums">${formatRupiah(summary.total)}</span></div>`;
    const disabled = s.busy || !summary.canSubmit;
    // No "Catatan" input: docs/contract.md § Advance payment says the stored paymentNote is
    // always derived by paymentLabel() (`method • ref`, else method), so a typed note would
    // never be saved. Referensi (paymentRef) is the stored free-text field.
    html += `<div class="fixed inset-0 z-30 flex items-end justify-center bg-scrim/70 p-page-margin safe-bottom" data-backdrop="1" data-action="close-advance">
      <div class="w-full max-w-md max-h-[85vh] overflow-y-auto rounded-xl bg-surface-container-high border border-outline-variant p-lg flex flex-col gap-md" onclick="event.stopPropagation()" role="dialog" aria-modal="true" aria-labelledby="advance-title">
        <div class="flex justify-between items-center"><h2 id="advance-title" class="font-headline text-headline-md">Bayar lanjut</h2><button type="button" data-action="close-advance" aria-label="Tutup" class="${closeBtnCls}"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>
        <p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(s.tenantName)} • ${escapeHtml(s.code)}</p>
        <form id="advance-form" class="flex flex-col gap-md" onsubmit="return false">
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Bulan</span>
            <select name="months" data-advance-field="months" data-advance-rerender="1" class="${inputCls}">${monthOpts.join('')}</select></label>
          <div class="grid grid-cols-2 gap-md">
            <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Mulai bulan</span>
              <select name="startMonth" data-advance-field="startMonth" data-advance-rerender="1" class="${inputCls}">${startMonthOpts}</select></label>
            <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Mulai tahun</span>
              <select name="startYear" data-advance-field="startYear" data-advance-rerender="1" class="${inputCls} font-mono">${startYearOpts}</select></label>
          </div>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Tanggal bayar</span>
            <input name="paidDate" type="date" value="${escapeHtml(f.paidDate)}" data-advance-field="paidDate" data-advance-rerender="1" class="${inputCls} font-mono" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Metode</span>
            <select name="method" data-advance-field="method" data-advance-rerender="1" class="${inputCls}">${methodOpts}</select></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Referensi (opsional)</span>
            <input name="paymentRef" value="${escapeHtml(f.paymentRef || '')}" placeholder="#TRX-88412" data-advance-field="paymentRef" class="${inputCls} font-mono" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Foto bukti (opsional)</span>
            ${preview}
            <input type="file" accept="image/*" data-action="proof-file" class="font-body text-body-sm text-primary" /></label>
          <section class="p-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-xs" aria-live="polite">
            ${totals}
            ${rows}
            ${warningLines}
            ${errorText ? `<p class="font-body text-body-sm text-error" role="alert">${escapeHtml(errorText)}</p>` : ''}
          </section>
          <button type="button" data-action="confirm-advance"${disabled ? ' disabled' : ''} aria-busy="${s.busy ? 'true' : 'false'}" class="w-full min-h-[44px] py-md rounded bg-primary text-on-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-primary-container disabled:opacity-50 disabled:cursor-not-allowed">${s.busy ? 'Menyimpan…' : 'Catat bayar lanjut'}</button>
          <button type="button" data-action="close-advance" class="w-full min-h-[44px] py-md rounded border border-outline-variant text-on-surface-variant font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-surface-container-low">Batal</button>
        </form>
      </div></div>`;
  }
  if (state.importConfirm) {
    const c = state.importConfirm;
    html += `<div class="fixed inset-0 z-30 flex items-end justify-center bg-scrim/70 p-page-margin safe-bottom" data-backdrop="1" data-action="close-import-confirm">
      <div class="w-full max-w-md rounded-xl bg-surface-container-high border border-outline-variant p-lg flex flex-col gap-md" onclick="event.stopPropagation()">
        <div class="flex justify-between items-center"><h2 class="font-headline text-headline-md">Impor backup?</h2><button type="button" data-action="close-import-confirm" aria-label="Tutup" class="${closeBtnCls}"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>
        <p class="font-body text-body-sm text-on-surface-variant">Semua kamar dan tagihan di HP ini akan diganti dengan isi file backup.</p>
        <div class="p-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-xs font-body text-body-md">
          <div class="flex justify-between gap-sm"><span class="text-on-surface-variant">Kamar</span><span class="font-mono tabular-nums">${c.roomCount}</span></div>
          <div class="flex justify-between gap-sm"><span class="text-on-surface-variant">Tagihan</span><span class="font-mono tabular-nums">${c.billCount}</span></div>
          <div class="flex justify-between gap-sm"><span class="text-on-surface-variant">Dibuat</span><span class="font-mono text-mono-sm">${escapeHtml(c.exportedAtLabel)}</span></div>
          <div class="flex justify-between gap-sm"><span class="text-on-surface-variant">Ukuran file</span><span class="font-mono tabular-nums">${escapeHtml(c.sizeLabel)}</span></div>
          <div class="flex justify-between gap-sm"><span class="text-on-surface-variant">Nama file</span><span class="font-mono text-mono-sm truncate">${escapeHtml(c.fileName || '-')}</span></div>
        </div>
        <button type="button" data-action="confirm-import" class="w-full py-md rounded bg-primary text-on-primary font-label text-label-lg">Impor &amp; ganti data</button>
        <button type="button" data-action="close-import-confirm" class="w-full py-md rounded border border-outline-variant font-label text-label-lg">Batal</button>
      </div></div>`;
  }
  if (state.wa) {
    const { message, phone } = state.wa;
    html += `<div class="fixed inset-0 z-30 flex items-end justify-center bg-scrim/70 p-page-margin safe-bottom" data-backdrop="1" data-action="close-wa"><div class="w-full max-w-md rounded-xl bg-surface-container-high border border-outline-variant p-lg flex flex-col gap-md" onclick="event.stopPropagation()"><div class="flex justify-between"><h2 class="font-headline text-headline-md">Kirim Pengingat WA</h2><button type="button" data-action="close-wa" aria-label="Tutup" class="${closeBtnCls}"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div><p class="p-md rounded bg-surface-container-low border border-outline-variant font-body text-body-md">${escapeHtml(message)}</p><a href="https://wa.me/${phone}?text=${encodeURIComponent(message)}" target="_blank" rel="noopener" class="w-full py-md rounded bg-primary text-on-primary text-center font-label text-label-lg">Buka WhatsApp & Kirim</a></div></div>`;
  }
  if (state.proof) {
    const p = state.proof;
    const img = p.proofImage || p.proofThumb;
    html += `<div class="fixed inset-0 z-30 flex items-end bg-scrim/70 p-page-margin safe-bottom" data-backdrop="1" data-action="close-proof"><div class="w-full max-w-md rounded-xl bg-surface-container-high p-lg border border-outline-variant flex flex-col gap-md" onclick="event.stopPropagation()">
      <div class="flex justify-between"><h2 class="font-headline text-headline-md">Bukti transfer</h2><button type="button" data-action="close-proof" aria-label="Tutup" class="${closeBtnCls}"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>
      <div class="p-md rounded bg-surface-container-low border border-outline-variant flex flex-col gap-sm">
        <div class="flex justify-between"><span class="font-mono text-mono-md text-primary">${escapeHtml(p.roomCode)}</span><span class="px-sm py-xs rounded-full bg-surface-container-high text-primary font-label text-label-sm">Terverifikasi</span></div>
        <p class="font-title text-title-md">${escapeHtml(p.tenantName)}</p>
        <p class="font-display text-display-lg-mobile tabular-nums">${formatRupiah(p.amount)}</p>
        <p class="font-body text-body-sm text-on-surface-variant">${escapeHtml(p.paidAtLabel || '')}</p>
        <p class="font-mono text-mono-sm text-on-surface-variant">${escapeHtml(p.paymentLine || '')}</p>
        ${img ? `<img src="${img}" class="mt-sm rounded-sm max-h-64 w-full object-contain bg-surface" alt="Bukti transfer" />` : ''}
      </div></div></div>`;
  }
  if (state.expenseForm) {
    const f = state.expenseForm;
    const dateValue = f.date || todayLocalDate();
    const errorHtml = f.error
      ? `<p class="font-body text-body-sm text-error" role="alert">${escapeHtml(f.error)}</p>`
      : '';
    html += `<div class="fixed inset-0 z-30 flex items-end justify-center bg-scrim/70 p-page-margin safe-bottom" data-backdrop="1" data-action="close-expense-form">
      <div class="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl bg-surface-container-high border border-outline-variant p-lg flex flex-col gap-md" onclick="event.stopPropagation()" role="dialog" aria-modal="true" aria-labelledby="expense-form-title">
        <div class="flex justify-between items-center"><h2 id="expense-form-title" class="font-headline text-headline-md">Catat pengeluaran</h2><button type="button" data-action="close-expense-form" aria-label="Tutup" class="${closeBtnCls}"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>
        <form id="expense-form" class="flex flex-col gap-md" onsubmit="return false">
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Jumlah (Rp)</span>
            <input name="amount" type="number" min="0" step="1000" inputmode="decimal" value="${escapeHtml(f.amount ?? '')}" class="${inputCls} font-mono tabular-nums" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Tanggal</span>
            <input name="date" type="date" value="${escapeHtml(dateValue)}" class="${inputCls} font-mono" /></label>
          <label class="flex flex-col gap-xs"><span class="font-label text-label-sm text-on-surface-variant">Catatan (opsional)</span>
            <input name="note" type="text" value="${escapeHtml(f.note ?? '')}" class="${inputCls}" /></label>
          ${errorHtml}
          <button type="button" data-action="confirm-expense" class="w-full min-h-[44px] py-md rounded bg-primary text-on-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-primary-container">Simpan pengeluaran</button>
        </form>
      </div></div>`;
  }
  overlayEl.innerHTML = html;
}
