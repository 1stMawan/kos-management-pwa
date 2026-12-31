/** Room occupancy helpers — vacant rooms have no bill for current period. */

export function isRoomVacant(room) {
  if (!room) return true;
  const name = (room.tenantName || '').trim();
  const key = name.toLowerCase();
  return (
    !name ||
    room.vacant === true ||
    key === 'kosong' ||
    key === '(kosong)' ||
    key === '-'
  );
}

export function roomDisplayName(room) {
  return isRoomVacant(room) ? 'Kamar kosong' : room.tenantName;
}

/** @param {string} code @param {number} index 1..10 */
export function createEmptyRoom(code, index = 1) {
  return {
    code,
    vacant: true,
    tenantName: '',
    phone: '',
    rent: 1_000_000 + (index % 5) * 50_000,
    dueDay: Math.min(28, 1 + ((index - 1) * 3) % 28),
    amenities: 'Kipas + KM Luar',
    occupation: '',
    area: '',
    moveInDate: null,
    emergencyName: null,
    emergencyPhone: null,
  };
}

export function createDefaultRooms(count = 10) {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const code = `K${String(n).padStart(2, '0')}`;
    return createEmptyRoom(code, n);
  });
}

export function normalizeRoomOnSave(room, fd) {
  const tenantName = String(fd.get('tenantName') || '').trim();
  const vacantToggle = fd.get('vacant') === 'on';
  const vacant = vacantToggle || !tenantName;

  // Validate rent/dueDay instead of silently clamping: a clamped typo would be
  // saved as a wrong tariff or due date with no way for the user to notice.
  const rentRaw = String(fd.get('rent') ?? '').trim();
  const rent = Number(rentRaw);
  if (rentRaw === '' || !Number.isFinite(rent) || rent < 0) {
    throw new Error('Tarif sewa tidak valid — isi angka 0 atau lebih');
  }
  const dueDayRaw = String(fd.get('dueDay') ?? '').trim();
  const dueDay = Number(dueDayRaw);
  if (dueDayRaw === '' || !Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) {
    throw new Error('Tanggal jatuh tempo harus angka bulat 1–31');
  }

  return {
    ...room,
    vacant,
    tenantName: vacant ? '' : tenantName,
    phone: vacant ? '' : String(fd.get('phone') || '').trim(),
    occupation: vacant ? '' : String(fd.get('occupation') || '').trim(),
    area: vacant ? '' : String(fd.get('area') || '').trim(),
    moveInDate: vacant ? null : String(fd.get('moveInDate') || '').trim() || null,
    emergencyName: vacant ? null : String(fd.get('emergencyName') || '').trim() || null,
    emergencyPhone: vacant ? null : String(fd.get('emergencyPhone') || '').trim() || null,
    rent,
    dueDay,
    amenities: String(fd.get('amenities') || '').trim() || room.amenities,
  };
}
