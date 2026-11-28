const db = require('../config/db');
const H = require('../utils/helpers');

function flash(res, msg, to) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  return res.redirect(to);
}

function isPengurus(u) {
  return u.role === 'admin' || u.role === 'sekretaris';
}

// 403 dengan halaman error standar (pola module lain)
function forbidden(res, msg) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: msg });
}

// Scope RT: pengurus RW = filter session (NULL = gabungan), pengurus RT = RT sendiri,
// warga = RT dari KK-nya (jadwal ronda & buku tamu ditampilkan per RT-nya).
function rtScope(req) {
  const u = req.session.user;
  if (u.role === 'warga') {
    return (db.prepare('SELECT rt_id FROM kk WHERE id = ?').get(u.kk_id) || {}).rt_id || null;
  }
  return H.scopeRt(req);
}

// Untuk aksi tulis (generate/grup/log): pengurus RW tanpa filter memilih RT via form.
function rtDipilih(req) {
  return rtScope(req) || Number(req.body && req.body.rt_id) || null;
}

// Nama kepala keluarga dari CSV kk_ids sebuah grup
function kepalaKeluarga(g) {
  const ids = String(g.kk_ids || '').split(',').map((x) => x.trim()).filter(Boolean);
  const names = [];
  for (const id of ids) {
    const w = db.prepare("SELECT nama FROM warga WHERE kk_id = ? AND status_keluarga = 'Kepala Keluarga' LIMIT 1").get(id);
    if (w) names.push(w.nama);
  }
  return names;
}

// GET /ronda — jadwal malam ini + 7 hari, CRUD grup (pengurus), buku tamu & log keamanan
exports.index = (req, res) => {
  const u = req.session.user;
  const rtId = rtScope(req);
  const rtBind = [rtId, rtId];
  const today = H.today();
  const jadwal = db.prepare(`
    SELECT j.*, g.nama AS grup, rrt.kode AS rt_kode FROM ronda_jadwal j
    LEFT JOIN ronda_group g ON g.id = j.grup_id
    LEFT JOIN rt rrt ON rrt.id = j.rt_id
    WHERE j.tanggal >= ? AND j.tanggal <= date(?, '+7 day') AND (? IS NULL OR j.rt_id = ?)
    ORDER BY j.tanggal, rrt.kode`).all(today, today, ...rtBind);
  const tonightList = jadwal.filter((j) => j.tanggal === today);
  const groups = db.prepare(`
    SELECT g.*, rrt.kode AS rt_kode FROM ronda_group g
    LEFT JOIN rt rrt ON rrt.id = g.rt_id
    WHERE (? IS NULL OR g.rt_id = ?) ORDER BY rrt.kode, g.id`).all(...rtBind).map((g) => {
    const ids = String(g.kk_ids || '').split(',').map((x) => x.trim()).filter(Boolean);
    const kkRows = ids.length
      ? db.prepare('SELECT id, blok, nomor_kk FROM kk WHERE id IN (' + ids.map(() => '?').join(',') + ') ORDER BY blok').all(...ids)
      : [];
    return Object.assign({}, g, { kk_list: kkRows, petugas_count: kepalaKeluarga(g).length });
  });
  const kkAktif = db.prepare("SELECT id, nomor_kk, blok FROM kk WHERE status_keluarga = 'Aktif' AND (? IS NULL OR rt_id = ?) ORDER BY blok").all(...rtBind);
  const logs = db.prepare(`
    SELECT l.*, rrt.kode AS rt_kode FROM keamanan_log l
    LEFT JOIN rt rrt ON rrt.id = l.rt_id
    WHERE (? IS NULL OR l.rt_id = ?)
    ORDER BY l.tanggal DESC, l.created_at DESC LIMIT 100`).all(...rtBind);
  res.render('ronda/index', {
    title: 'Jadwal Ronda & Keamanan',
    jadwal,
    tonightList,
    groups,
    kkAktif,
    logs,
    isPengurus: isPengurus(u),
    hariId: H.HARI_ID
  });
};

// POST /ronda/generate — isi jadwal N minggu ke depan utk SATU RT, rotasi grup by id,
// skip tanggal yang sudah ada (UNIQUE(rt_id, tanggal) + INSERT OR IGNORE)
exports.generate = (req, res) => {
  const rtId = rtDipilih(req);
  if (!rtId) return flash(res, 'Pilih RT terlebih dahulu untuk membuat jadwal ronda.', '/ronda');
  const minggu = Math.min(Math.max(parseInt(req.body.minggu, 10) || 4, 1), 12);
  const groups = db.prepare('SELECT * FROM ronda_group WHERE rt_id = ? ORDER BY id').all(rtId);
  if (!groups.length) return flash(res, 'Belum ada grup ronda di RT ini. Tambahkan grup terlebih dahulu.', '/ronda');
  const insert = db.prepare(`
    INSERT OR IGNORE INTO ronda_jadwal (tanggal, rt_id, grup_id, petugas, pos, keterangan)
    VALUES (?,?,?,?,?,?)`);
  let dibuat = 0;
  const today = H.today();
  for (let i = 1; i <= minggu * 7; i++) {
    const tanggal = db.prepare("SELECT date(?, '+' || ? || ' day') d").get(today, i).d;
    const g = groups[i % groups.length];
    const petugas = kepalaKeluarga(g).join(', ');
    const pos = 'Pos ' + ((i % 3) + 1);
    const info = insert.run(tanggal, rtId, g.id, petugas || g.nama, pos, 'Otomatis (rotasi grup)');
    if (info.changes > 0) dibuat++;
  }
  return flash(res, 'Generate selesai: ' + dibuat + ' jadwal dibuat untuk ' + minggu + ' minggu ke depan.', '/ronda');
};

// ---------- CRUD ronda_group (admin+sekretaris, per RT) ----------
exports.grupTambah = (req, res) => {
  const rtId = rtDipilih(req);
  if (!rtId) return flash(res, 'Pilih RT terlebih dahulu untuk menambah grup ronda.', '/ronda');
  const nama = String(req.body.nama || '').trim();
  const keterangan = String(req.body.keterangan || '').trim();
  if (!nama) return flash(res, 'Nama grup wajib diisi.', '/ronda');
  // hanya KK lingkungan RT tsb yang boleh masuk grup
  const kkIds = [].concat(req.body.kk_ids || []).map(String).filter((x) => /^\d+$/.test(x))
    .filter((x) => db.prepare('SELECT 1 FROM kk WHERE id = ? AND rt_id = ?').get(x, rtId));
  db.prepare('INSERT INTO ronda_group (rt_id, nama, kk_ids, keterangan) VALUES (?,?,?,?)')
    .run(rtId, nama, kkIds.join(','), keterangan || null);
  return flash(res, 'Grup "' + nama + '" ditambahkan.', '/ronda');
};

exports.grupEdit = (req, res) => {
  const rtId = rtScope(req);
  const id = Number(req.params.id);
  const g = db.prepare('SELECT * FROM ronda_group WHERE id = ?').get(id);
  if (!g) return flash(res, 'Grup tidak ditemukan.', '/ronda');
  if (rtId != null && g.rt_id !== rtId) return forbidden(res, 'Anda hanya dapat mengubah grup ronda RT Anda sendiri.');
  const nama = String(req.body.nama || '').trim() || g.nama;
  const keterangan = String(req.body.keterangan || '').trim();
  const kkIds = [].concat(req.body.kk_ids || []).map(String).filter((x) => /^\d+$/.test(x))
    .filter((x) => db.prepare('SELECT 1 FROM kk WHERE id = ? AND (? IS NULL OR rt_id = ?)').get(x, g.rt_id, g.rt_id));
  db.prepare('UPDATE ronda_group SET nama = ?, kk_ids = ?, keterangan = ? WHERE id = ?')
    .run(nama, kkIds.join(','), keterangan || null, id);
  return flash(res, 'Grup "' + nama + '" diperbarui.', '/ronda');
};

exports.grupHapus = (req, res) => {
  const rtId = rtScope(req);
  const id = Number(req.params.id);
  const g = db.prepare('SELECT * FROM ronda_group WHERE id = ?').get(id);
  if (!g) return flash(res, 'Grup tidak ditemukan.', '/ronda');
  if (rtId != null && g.rt_id !== rtId) return forbidden(res, 'Anda hanya dapat menghapus grup ronda RT Anda sendiri.');
  db.prepare('UPDATE ronda_jadwal SET grup_id = NULL WHERE grup_id = ?').run(id);
  db.prepare('DELETE FROM ronda_group WHERE id = ?').run(id);
  return flash(res, 'Grup "' + g.nama + '" dihapus (jadwal tetap ada tanpa grup).', '/ronda');
};

// POST /ronda/jadwal/edit/:id — ubah petugas/pos/keterangan (hanya jadwal RT sendiri)
exports.jadwalEdit = (req, res) => {
  const rtId = rtScope(req);
  const id = Number(req.params.id);
  const j = db.prepare('SELECT * FROM ronda_jadwal WHERE id = ?').get(id);
  if (!j) return flash(res, 'Jadwal tidak ditemukan.', '/ronda');
  if (rtId != null && j.rt_id !== rtId) return forbidden(res, 'Anda hanya dapat mengubah jadwal ronda RT Anda sendiri.');
  const petugas = String(req.body.petugas || '').trim();
  const pos = String(req.body.pos || '').trim();
  const keterangan = String(req.body.keterangan || '').trim();
  db.prepare('UPDATE ronda_jadwal SET petugas = ?, pos = ?, keterangan = ? WHERE id = ?')
    .run(petugas || null, pos || null, keterangan || null, id);
  return flash(res, 'Jadwal ' + j.tanggal + ' diperbarui.', '/ronda');
};

// ---------- Buku Tamu & Laporan Keamanan (per RT) ----------
const LOG_JENIS = ['Buku Tamu', 'Laporan Kejadian', 'Patroli'];

exports.logTambah = (req, res) => {
  const u = req.session.user;
  const rtId = rtDipilih(req);
  if (!rtId) return flash(res, 'Pilih RT terlebih dahulu untuk mencatat keamanan.', '/ronda');
  let jenis = String(req.body.jenis || 'Laporan').trim();
  if (!LOG_JENIS.includes(jenis)) jenis = 'Laporan Kejadian';
  // warga boleh menambahkan jenis 'Buku Tamu' atau 'Laporan Kejadian' saja
  if (!isPengurus(u) && jenis === 'Patroli') jenis = 'Laporan Kejadian';
  const isi = String(req.body.isi || '').trim();
  if (!isi) return flash(res, 'Isi laporan wajib diisi.', '/ronda');
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.tanggal || '')) ? req.body.tanggal : H.today();
  const waktu = String(req.body.waktu || '').trim();
  const tujuan = String(req.body.tujuan || '').trim();
  const namaPelapor = isPengurus(u) ? (String(req.body.nama_pelapor || '').trim() || u.nama) : u.nama;
  db.prepare('INSERT INTO keamanan_log (rt_id, tanggal, waktu, jenis, nama_pelapor, tujuan, isi) VALUES (?,?,?,?,?,?,?)')
    .run(rtId, tanggal, waktu || null, jenis, namaPelapor, tujuan || null, isi);
  return flash(res, 'Entri "' + jenis + '" berhasil disimpan.', '/ronda');
};

exports.logHapus = (req, res) => {
  const rtId = rtScope(req);
  const id = Number(req.params.id);
  const l = db.prepare('SELECT * FROM keamanan_log WHERE id = ?').get(id);
  if (!l) return flash(res, 'Entri tidak ditemukan.', '/ronda');
  if (rtId != null && l.rt_id !== rtId) return forbidden(res, 'Anda hanya dapat menghapus entri keamanan RT Anda sendiri.');
  db.prepare('DELETE FROM keamanan_log WHERE id = ?').run(id);
  return flash(res, 'Entri keamanan dihapus.', '/ronda');
};
