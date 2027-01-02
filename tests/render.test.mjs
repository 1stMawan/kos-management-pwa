// Render-layer flow tests: the screens themselves (HTML strings produced by js/render.js)
// over the real data modules with fake-indexeddb and a minimal element stub. render* only
// assign `innerHTML`, so no browser or DOM library is needed to lock the user-visible output.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { clearAllData, getAllRooms, putBill, putRoom, setMeta } from '../js/db.js';
import { completeSetupWizard, ensureSeeded } from '../js/seed.js';
import {
  renderDashboard,
  renderDetail,
  renderEdit,
  renderHistory,
  renderKelola,
  renderOverlay,
} from '../js/render.js';
import {
  billId,
  dueDateForPeriod,
  escapeHtml,
  formatRupiah,
  monthLabel,
  periodKey,
} from '../js/utils.js';
import { PERSIST_GRANTED_TEXT } from '../js/storage-info.js';
import { renderSetup } from '../js/render-setup.js';
import { shellHeader } from '../js/shell.js';
import { saveKosLogo, saveKosName, saveRoomCount } from '../js/general-settings.js';

const NOW = new Date();
const Y = NOW.getFullYear();
const M = NOW.getMonth();
const PERIOD = periodKey(Y, M);

function el() {
  return { innerHTML: '' };
}

function shiftPeriod(period, delta) {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return periodKey(d.getFullYear(), d.getMonth());
}

const PREV = shiftPeriod(PERIOD, -1);

/** A date 10 days ahead: outside the 3-day reminder window on any calendar day. */
function futureDue() {
  return new Date(Y, M, NOW.getDate() + 10).toISOString();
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
  const due = extra.dueDate ?? dueDateForPeriod(y, m - 1, day).toISOString();
  return {
    id: billId(code, period),
    roomCode: code,
    period,
    tenantName: extra.tenantName ?? 'Penghuni',
    amount: extra.amount ?? 1000000,
    dueDate: due,
    status,
    paidAt: status === 'paid' ? new Date(y, m - 1, 1, 9, 0).toISOString() : null,
    paymentMethod: status === 'paid' ? 'Transfer BCA' : null,
    paymentRef: null,
    paymentNote: status === 'paid' ? 'Transfer BCA' : null,
    proofThumb: extra.proofThumb ?? null,
    proofImage: extra.proofImage ?? null,
  };
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
  await completeSetupWizard();
});

test('dashboard renders 10 vacant rooms with filter counts and no pay action', async () => {
  const app = el();
  await renderDashboard(app, { filter: 'all' });
  assert.equal((app.innerHTML.match(/Kamar kosong/g) || []).length, 10);
  assert.match(app.innerHTML, /Semua \(10\)/);
  assert.match(app.innerHTML, /Kosong \(10\)/);
  assert.match(app.innerHTML, /Belum ada penghuni — isi data lewat kamar kosong/);
  assert.doesNotMatch(app.innerHTML, /Tandai Lunas/);
});

test('dashboard shows an occupied unpaid room card with tenant, rent, due day and Tandai Lunas', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', phone: '081234567890', rent: 1250000, dueDay: 5 });
  await putBill(makeBill('K01', PERIOD, 'unpaid', { tenantName: 'Bu Sri', amount: 1250000, dueDate: futureDue() }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });
  assert.match(app.innerHTML, /Bu Sri/);
  assert.ok(app.innerHTML.includes(formatRupiah(1250000)));
  assert.ok(app.innerHTML.includes('data-action="mark-paid" data-code="K01"'));
  assert.ok(app.innerHTML.includes('Tandai Lunas'));
  assert.match(app.innerHTML, /Belum Bayar \(1\)/);
  assert.match(app.innerHTML, /0\/1 Lunas/);
});

test('dashboard totals collected vs remaining and renders paid cards as Lunas', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await setRoom('K02', { vacant: false, tenantName: 'Pak Budi', rent: 900000 });
  await putBill(makeBill('K01', PERIOD, 'paid', { tenantName: 'Bu Sri', amount: 1000000 }));
  await putBill(makeBill('K02', PERIOD, 'unpaid', { tenantName: 'Pak Budi', amount: 900000, dueDate: futureDue() }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });
  assert.match(app.innerHTML, /Pemasukan/);
  assert.match(app.innerHTML, /1\/2 Lunas/);
  assert.ok(app.innerHTML.includes(`Sisa tagihan ${formatRupiah(900000)} dari 1 kamar`));
  assert.ok(app.innerHTML.includes('data-action="open-detail" data-code="K01"'));
  assert.ok(app.innerHTML.includes('>Lunas<'));
  assert.ok(app.innerHTML.includes('data-action="mark-paid" data-code="K02"'));
});

test('dashboard status filter limits the cards to the matching rooms', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await setRoom('K02', { vacant: false, tenantName: 'Pak Budi', rent: 900000 });
  await putBill(makeBill('K01', PERIOD, 'paid', { tenantName: 'Bu Sri', amount: 1000000 }));
  await putBill(makeBill('K02', PERIOD, 'unpaid', { tenantName: 'Pak Budi', amount: 900000, dueDate: futureDue() }));

  const paid = el();
  await renderDashboard(paid, { filter: 'paid' });
  assert.match(paid.innerHTML, /Bu Sri/);
  assert.doesNotMatch(paid.innerHTML, /Pak Budi/);

  const unpaid = el();
  await renderDashboard(unpaid, { filter: 'unpaid' });
  assert.match(unpaid.innerHTML, /Pak Budi/);
  assert.doesNotMatch(unpaid.innerHTML, /Bu Sri/);

  const vacant = el();
  await renderDashboard(vacant, { filter: 'vacant' });
  assert.equal((vacant.innerHTML.match(/Kamar kosong/g) || []).length, 8);
  assert.doesNotMatch(vacant.innerHTML, /Bu Sri/);
});

test('dashboard escapes tenant names and amenities in the rendered HTML', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  await setRoom('K01', { vacant: false, tenantName: evil, amenities: evil, rent: 1000000 });
  await putBill(makeBill('K01', PERIOD, 'unpaid', { tenantName: evil, dueDate: futureDue() }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });
  assert.ok(!app.innerHTML.includes(evil));
  assert.ok(app.innerHTML.includes(escapeHtml(evil)));
});

test('dashboard lists overdue unpaid bills under Pengingat hari ini and drops them once paid', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  const overdue = new Date(Y, M, NOW.getDate() - 5).toISOString();
  await putBill(makeBill('K01', PERIOD, 'unpaid', { tenantName: 'Bu Sri', dueDate: overdue }));
  const app = el();
  await renderDashboard(app, { filter: 'all' });
  assert.match(app.innerHTML, /Pengingat hari ini/);
  assert.match(app.innerHTML, /1 kamar/);
  assert.match(app.innerHTML, /Telat 5 hari/);

  await putBill(makeBill('K01', PERIOD, 'paid', { tenantName: 'Bu Sri' }));
  const after = el();
  await renderDashboard(after, { filter: 'all' });
  assert.doesNotMatch(after.innerHTML, /Pengingat hari ini/);
});

test('dashboard shows the backup nudge until a recent backup exists', async () => {
  const fresh = el();
  await renderDashboard(fresh, { filter: 'all' });
  assert.ok(fresh.innerHTML.includes('Terakhir backup: Belum pernah'));
  assert.ok(fresh.innerHTML.includes('Belum ada backup — ekspor backup sekarang'));

  await setMeta('lastExportAt', NOW.toISOString());
  const after = el();
  await renderDashboard(after, { filter: 'all' });
  assert.doesNotMatch(after.innerHTML, /Belum ada backup/);
  assert.doesNotMatch(after.innerHTML, /Terakhir backup: Belum pernah/);
});

test('occupied room detail shows the current bill card and the Tagihan list with past bills', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1250000, dueDay: 5, moveInDate: `${PREV}-01` });
  await putBill(makeBill('K01', PERIOD, 'unpaid', { tenantName: 'Bu Sri', amount: 1250000, dueDate: futureDue() }));
  await putBill(makeBill('K01', PREV, 'paid', { tenantName: 'Bu Sri', amount: 1250000, proofThumb: 'data:image/jpeg;base64,AAA' }));
  const app = el();
  assert.equal(await renderDetail(app, 'K01'), true);
  assert.ok(app.innerHTML.includes('data-action="mark-paid" data-code="K01"'));
  assert.match(app.innerHTML, /Tandai Lunas Sekarang/);
  assert.ok(app.innerHTML.includes(`data-bill-id="K01_${PERIOD}"`));
  assert.ok(app.innerHTML.includes(`data-bill-id="K01_${PREV}"`));
  assert.ok(app.innerHTML.includes('Bulan ini'));
  assert.ok(app.innerHTML.includes(`data-action="view-proof" data-id="K01_${PREV}"`));
  assert.ok(app.innerHTML.includes('Lihat bukti'));
  assert.ok(app.innerHTML.includes('data-action="wa-reminder" data-code="K01"'));
  assert.ok(app.innerHTML.includes('data-action="open-advance" data-code="K01"'));
  assert.doesNotMatch(app.innerHTML, /Buat tagihan terlewat/);
});

test('vacant room detail shows Kosong with no Tagihan section, and stored bills still render', async () => {
  await setRoom('K03', { vacant: true, tenantName: '' });
  const app = el();
  assert.equal(await renderDetail(app, 'K03'), true);
  assert.match(app.innerHTML, /Kosong/);
  assert.match(app.innerHTML, /Belum ada penghuni/);
  assert.ok(!app.innerHTML.includes('tagihan-heading'));

  await putBill(makeBill('K03', PREV, 'paid', { tenantName: 'Mbak Rina' }));
  const hist = el();
  assert.equal(await renderDetail(hist, 'K03'), true);
  assert.ok(hist.innerHTML.includes('tagihan-heading'));
  assert.ok(hist.innerHTML.includes(`data-bill-id="K03_${PREV}"`));
  assert.ok(hist.innerHTML.includes(`data-action="view-proof" data-id="K03_${PREV}"`));
  assert.match(hist.innerHTML, /Lunas/);
  assert.match(hist.innerHTML, /Rincian/);
});

test('occupied room with unbilled months offers Buat tagihan terlewat with the missing month count', async () => {
  const twoAgo = shiftPeriod(PERIOD, -2);
  await setRoom('K04', { vacant: false, tenantName: 'Mas Andi', rent: 1000000, moveInDate: `${twoAgo}-01` });
  await putBill(makeBill('K04', PERIOD, 'unpaid', { tenantName: 'Mas Andi', dueDate: futureDue() }));
  const app = el();
  assert.equal(await renderDetail(app, 'K04'), true);
  assert.ok(app.innerHTML.includes('data-action="open-backfill" data-code="K04"'));
  assert.ok(app.innerHTML.includes('Buat tagihan terlewat (2 bulan)'));
});

test('detail and edit return false without rendering for an unknown room code', async () => {
  const app = el();
  assert.equal(await renderDetail(app, 'K99'), false);
  assert.equal(app.innerHTML, '');
  const edit = el();
  assert.equal(await renderEdit(edit, 'K99'), false);
  assert.equal(edit.innerHTML, '');
});

test('history lists only paid bills for the selected month with the total and 6 month chips', async () => {
  await setRoom('K01', { vacant: false, tenantName: 'Bu Sri', rent: 1000000 });
  await setRoom('K02', { vacant: false, tenantName: 'Pak Budi', rent: 900000 });
  await putBill(makeBill('K01', PERIOD, 'paid', { tenantName: 'Bu Sri', amount: 1000000 }));
  await putBill(makeBill('K02', PERIOD, 'unpaid', { tenantName: 'Pak Budi', amount: 900000, dueDate: futureDue() }));
  const app = el();
  const state = { historyPeriod: PERIOD };
  await renderHistory(app, state);
  assert.match(app.innerHTML, /1 transaksi lunas/);
  assert.ok(app.innerHTML.includes(formatRupiah(1000000)));
  assert.match(app.innerHTML, /Bu Sri/);
  assert.doesNotMatch(app.innerHTML, /Pak Budi/);
  assert.equal((app.innerHTML.match(/data-action="set-history-period"/g) || []).length, 6);

  const dflt = el();
  const freshState = {};
  await renderHistory(dflt, freshState);
  assert.equal(freshState.historyPeriod, PERIOD);

  const empty = el();
  await renderHistory(empty, { historyPeriod: PREV });
  assert.match(empty.innerHTML, /Belum ada pembayaran bulan ini/);
});

test('settings screen renders backup controls, storage line, room list and shell status', async () => {
  const app = el();
  await renderKelola(app, { ok: true, cache: 'kosku-cache-v30', cached: 21, total: 21, failed: [] }, null);
  assert.ok(app.innerHTML.includes('Ekspor ringkas'));
  assert.ok(app.innerHTML.includes('data-action="export-data" data-mode="compact"'));
  assert.ok(app.innerHTML.includes('data-action="export-data" data-mode="full"'));
  assert.ok(app.innerHTML.includes('Impor Backup'));
  assert.ok(app.innerHTML.includes('Reset ke 10 kamar kosong'));
  assert.ok(app.innerHTML.includes('Terakhir backup: Belum pernah'));
  assert.ok(app.innerHTML.includes('Perkiraan pemakaian tidak tersedia di browser ini'));
  assert.ok(app.innerHTML.includes('Shell offline siap: 21/21 berkas (kosku-cache-v30).'));
  assert.equal((app.innerHTML.match(/data-action="open-edit"/g) || []).length, 10);

  const withStorage = el();
  await renderKelola(withStorage, null, { supported: true, persisted: true, usage: 1048576, quota: 104857600 });
  assert.ok(withStorage.innerHTML.includes('Terpakai: '));
  assert.ok(withStorage.innerHTML.includes(PERSIST_GRANTED_TEXT));
  assert.ok(withStorage.innerHTML.includes('Status shell offline belum tercatat'));
});

test('edit screen prefills stored values, escapes them and reflects the vacant checkbox', async () => {
  const evil = 'Bu "Sri" <x>';
  await setRoom('K01', { vacant: false, tenantName: evil, rent: 1250000, dueDay: 7 });
  const app = el();
  assert.equal(await renderEdit(app, 'K01'), true);
  assert.ok(app.innerHTML.includes(`value="${escapeHtml(evil)}"`));
  assert.doesNotMatch(app.innerHTML, /name="vacant" checked/);
  assert.ok(app.innerHTML.includes('value="1250000"'));
  assert.ok(app.innerHTML.includes('value="7"'));

  const vacant = el();
  assert.equal(await renderEdit(vacant, 'K02'), true);
  assert.match(vacant.innerHTML, /name="vacant" checked/);
});

test('mark-paid overlay renders the sheet for the bill month with the stored method selected', async () => {
  const o = el();
  const [py, pm] = PREV.split('-').map(Number);
  renderOverlay(o, {
    markPaid: {
      billId: `K01_${PREV}`,
      code: 'K01',
      period: PREV,
      tenantName: 'Bu Sri',
      amount: 1250000,
      method: 'Transfer BCA',
      paymentRef: 'TRX-1',
      preview: null,
      proofThumb: null,
      proofImage: null,
    },
  });
  assert.ok(o.innerHTML.includes('Tandai lunas'));
  assert.ok(o.innerHTML.includes('Bu Sri'));
  assert.ok(o.innerHTML.includes(formatRupiah(1250000)));
  assert.ok(o.innerHTML.includes(`Tagihan ${monthLabel(py, pm - 1)}`));
  assert.ok(o.innerHTML.includes('value="Transfer BCA" selected'));
  assert.ok(o.innerHTML.includes('data-action="confirm-mark-paid"'));
  assert.ok(o.innerHTML.includes('aria-label="Tutup"'));
});

test('overlays escape tenant text and encode the WhatsApp link', async () => {
  const evil = '<script>alert(1)</script>';
  const o = el();
  renderOverlay(o, {
    markPaid: {
      period: PERIOD,
      code: 'K01',
      tenantName: evil,
      amount: 1000000,
      method: 'Transfer BCA',
      paymentRef: '',
      preview: null,
    },
    wa: { message: `Halo ${evil}`, phone: '6281234567890' },
  });
  assert.ok(!o.innerHTML.includes(evil));
  assert.ok(o.innerHTML.includes(escapeHtml(evil)));
  assert.ok(o.innerHTML.includes(`https://wa.me/6281234567890?text=${encodeURIComponent(`Halo ${evil}`)}`));
});

test('attach-proof, proof viewer and import-confirm overlays render their content and clear when idle', async () => {
  const attach = el();
  renderOverlay(attach, {
    attachProof: {
      billId: `K01_${PERIOD}`,
      code: 'K01',
      period: PERIOD,
      tenantName: 'Bu Sri',
      amount: 1000000,
      method: 'Transfer BCA',
      paymentRef: '',
      preview: 'data:image/jpeg;base64,PREVIEW',
    },
  });
  assert.ok(attach.innerHTML.includes('Simpan bukti'));
  assert.ok(attach.innerHTML.includes('data-action="confirm-attach-proof"'));
  assert.ok(attach.innerHTML.includes('src="data:image/jpeg;base64,PREVIEW"'));

  const proof = el();
  renderOverlay(proof, {
    proof: {
      roomCode: 'K01',
      tenantName: 'Bu Sri',
      amount: 1000000,
      paidAtLabel: '1 Des 2026 • 09:00 WIB',
      paymentLine: 'Transfer BCA • TRX-1',
      proofThumb: 'data:image/jpeg;base64,THUMB',
      proofImage: null,
    },
  });
  assert.ok(proof.innerHTML.includes('Bukti transfer'));
  assert.ok(proof.innerHTML.includes('Terverifikasi'));
  assert.ok(proof.innerHTML.includes('src="data:image/jpeg;base64,THUMB"'));
  assert.ok(proof.innerHTML.includes('Transfer BCA • TRX-1'));

  const imp = el();
  renderOverlay(imp, {
    importConfirm: {
      roomCount: 10,
      billCount: 14,
      exportedAtLabel: '1 Des 2026',
      sizeLabel: '12,3 KB',
      fileName: 'kosku-backup-2026-12-01.json',
    },
  });
  assert.ok(imp.innerHTML.includes('Impor backup?'));
  assert.ok(imp.innerHTML.includes('Impor &amp; ganti data'));
  assert.ok(imp.innerHTML.includes('kosku-backup-2026-12-01.json'));

  // A backup exported before the Kosku rename keeps showing its own file name.
  const oldName = `${['dah', 'lia-kost'].join('')}-backup-2026-11-30.json`;
  const legacy = el();
  renderOverlay(legacy, {
    importConfirm: {
      roomCount: 10,
      billCount: 14,
      exportedAtLabel: '30 Nov 2026',
      sizeLabel: '12,1 KB',
      fileName: oldName,
    },
  });
  assert.ok(legacy.innerHTML.includes(oldName));

  const idle = el();
  renderOverlay(idle, {});
  assert.equal(idle.innerHTML, '');
});


test('settings screen shows Pengaturan umum above backup with name, room-count and logo controls', async () => {
  const app = el();
  await renderKelola(app, null, null);
  const html = app.innerHTML;
  assert.ok(html.includes('>Pengaturan umum</h2>'));
  assert.ok(html.indexOf('Pengaturan umum') < html.indexOf('Backup JSON'), 'Pengaturan umum is the first section');
  assert.ok(html.includes('id="kos-name-form"'));
  assert.ok(html.includes('name="kosName"'));
  assert.ok(html.includes('maxlength="40"'));
  assert.ok(html.includes('placeholder="Kosku"'));
  assert.ok(html.includes('Simpan nama kos'));
  assert.ok(html.includes('id="room-count-form"'));
  assert.ok(html.includes('name="roomCount"'));
  assert.ok(html.includes('type="number" min="1" max="99" step="1"'));
  assert.ok(/name="roomCount"[^>]*value="10"/.test(html), 'room count prefilled with the current count');
  assert.ok(html.includes('Simpan jumlah kamar'));
  assert.ok(html.includes('data-action="logo-file"'));
  assert.ok(html.includes('accept="image/*"'));
  assert.ok(html.includes('Pilih logo'));
  assert.ok(html.includes('Gambar JPG/PNG maksimal 5 MB'));
  assert.doesNotMatch(html, /data-action="clear-logo"/);
  // Existing kelola sections stay below.
  assert.ok(html.includes('Ekspor ringkas'));
  assert.ok(html.includes('Penyimpanan HP'));
  assert.ok(html.includes('Aplikasi offline'));
});

test('kelola prefills the stored kos name and room count, escaping the name', async () => {
  const evil = 'Bu "Sri" <x>';
  await saveKosName(evil);
  const lowered = await saveRoomCount('7');
  assert.equal(lowered.ok, true);
  const app = el();
  await renderKelola(app);
  assert.ok(app.innerHTML.includes(`value="${escapeHtml(evil)}"`));
  assert.ok(!app.innerHTML.includes(`value="${evil}"`));
  assert.ok(/name="roomCount"[^>]*value="7"/.test(app.innerHTML));
});

test('kelola logo preview uses a fixed 48x48 object-cover box and Hapus logo only when a logo is stored', async () => {
  const empty = el();
  await renderKelola(empty);
  assert.doesNotMatch(empty.innerHTML, /data-action="clear-logo"/);
  assert.match(empty.innerHTML, /class="w-12 h-12 rounded overflow-hidden border border-outline-variant shrink-0 bg-surface-container-high flex items-center justify-center"><span class="material-symbols-outlined[^"]*" aria-hidden="true">image<\/span>/);

  await saveKosLogo('data:image/png;base64,LOGO');
  const app = el();
  await renderKelola(app);
  assert.ok(
    app.innerHTML.includes(
      '<div class="w-12 h-12 rounded overflow-hidden border border-outline-variant shrink-0"><img src="data:image/png;base64,LOGO" alt="Logo kos" class="w-12 h-12 object-cover" /></div>',
    ),
  );
  assert.ok(app.innerHTML.includes('data-action="clear-logo"'));
  assert.ok(app.innerHTML.includes('Hapus logo'));
  assert.doesNotMatch(app.innerHTML, /width:\s*auto/);
});

test('dashboard and history headers render the stored kos name and a 32x32 object-cover logo', async () => {
  await saveKosName('Dahlia Kost');
  await saveKosLogo('data:image/png;base64,LOGO');

  for (const [where, draw] of [
    ['dashboard', (target) => renderDashboard(target, { filter: 'all' })],
    ['history', (target) => renderHistory(target, { historyPeriod: PERIOD })],
  ]) {
    const app = el();
    await draw(app);
    assert.ok(app.innerHTML.includes('>Dahlia Kost</h1>'), `${where}: stored kos name in the h1`);
    assert.ok(app.innerHTML.includes('<div class="flex items-center gap-sm min-w-0">'), `${where}: name row can shrink`);
    assert.ok(app.innerHTML.includes('<div class="min-w-0"><h1 class="font-headline text-headline-md text-on-surface truncate">'), `${where}: truncated h1 inside min-w-0`);
    const logoTag = (app.innerHTML.match(/<img src="data:image\/png;base64,LOGO"[^>]*>/) || [''])[0];
    assert.equal(
      logoTag,
      '<img src="data:image/png;base64,LOGO" alt="Logo kos" class="w-8 h-8 rounded object-cover shrink-0 border border-outline-variant" />',
      `${where}: fixed 32x32 logo slot`,
    );
    assert.doesNotMatch(logoTag, /width:\s*auto/);
    assert.doesNotMatch(logoTag, /style=/);
    assert.ok(!app.innerHTML.includes('>home_work</span>'), `${where}: placeholder replaced by the logo`);
  }
});

test('dashboard header falls back to Kosku for an empty or whitespace name and escapes HTML in a name', async () => {
  const fresh = el();
  await renderDashboard(fresh, { filter: 'all' });
  assert.ok(fresh.innerHTML.includes('<h1 class="font-headline text-headline-md text-on-surface truncate">Kosku</h1>'));
  assert.ok(fresh.innerHTML.includes('>home_work</span>'));
  assert.doesNotMatch(fresh.innerHTML, /alt="Logo kos"/);

  await saveKosName('');
  const cleared = el();
  await renderDashboard(cleared, { filter: 'all' });
  assert.ok(cleared.innerHTML.includes('>Kosku</h1>'));

  await setMeta('kosName', '   ');
  const blank = el();
  await renderDashboard(blank, { filter: 'all' });
  assert.ok(blank.innerHTML.includes('>Kosku</h1>'));

  const evil = '<img src=x onerror=alert(1)>';
  await saveKosName(evil);
  const app = el();
  await renderDashboard(app, { filter: 'all' });
  assert.ok(!app.innerHTML.includes(evil));
  assert.ok(app.innerHTML.includes(`>${escapeHtml(evil)}</h1>`));
});

test('shellHeader without kosName or logo still renders Kosku and the placeholder tile', () => {
  const html = shellHeader({ tab: 'kamar', subtitle: `10 Kamar • ${monthLabel(Y, M)}` });
  assert.ok(html.includes('>Kosku</h1>'));
  assert.ok(html.includes('>home_work</span>'));
  assert.doesNotMatch(html, /alt="Logo kos"/);
});

test('dashboard and history subtitles show the real room count after lowering to 7 rooms', async () => {
  const lowered = await saveRoomCount('7');
  assert.equal(lowered.ok, true);
  assert.equal(lowered.roomCount, 7);

  const dash = el();
  await renderDashboard(dash, { filter: 'all' });
  assert.ok(dash.innerHTML.includes(`7 Kamar • ${monthLabel(Y, M)}`));
  assert.doesNotMatch(dash.innerHTML, /10 Kamar/);

  const hist = el();
  await renderHistory(hist, { historyPeriod: PERIOD });
  assert.ok(hist.innerHTML.includes(`7 Kamar • ${monthLabel(Y, M)}`));
  assert.doesNotMatch(hist.innerHTML, /10 Kamar/);
});

test('setup screen keeps the Kosku heading even when a kos name is stored', async () => {
  await saveKosName('Dahlia Kost');
  const app = el();
  await renderSetup(app);
  assert.ok(app.innerHTML.includes('Setup Kosku'));
  assert.ok(!app.innerHTML.includes('Dahlia Kost'));
});
