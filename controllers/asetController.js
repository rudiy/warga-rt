const db = require('../config/db');
const H = require('../utils/helpers');

const KONDISI = ['Baik', 'Rusak Ringan', 'Rusak Berat'];
const KATEGORI_ASET = ['Perabotan', 'Elektronik', 'Fasilitas Umum', 'Kebersihan', 'Lain'];

function flashBack(res, msg, to) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect(to);
}

function denyRt(res, msg) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: msg });
}

function rtDariKk(kkId) {
  if (kkId == null) return null;
  return (db.prepare('SELECT rt_id FROM kk WHERE id=?').get(kkId) || {}).rt_id || null;
}

// Pengurus tingkat RW = role admin tanpa rt_id
function isRwAdmin(u) {
  return u.role === 'admin' && !u.rt_id;
}

// Scope RT: warga -> RT dari kk-nya; pengurus RT -> rt_id sendiri; pengurus RW -> filter sesi (NULL = semua)
function scopeRt(req) {
  const u = req.session.user;
  if (u.role === 'warga') return rtDariKk(u.kk_id);
  return H.scopeRt(req);
}

// RT tujuan untuk data baru: pengikut RT otomatis, pengurus RW memilih eksplisit
function rtBaru(req, bodyRtId) {
  const u = req.session.user;
  if (!isRwAdmin(u)) return u.rt_id || scopeRt(req);
  const picked = parseInt(String(bodyRtId == null ? '' : bodyRtId), 10) || scopeRt(req);
  if (!picked) return null;
  return db.prepare('SELECT id FROM rt WHERE id=? AND aktif=1').get(picked) ? picked : null;
}

// GET /aset — daftar aset + statistik + riwayat peminjaman (sesuai scope RT)
exports.getIndex = (req, res) => {
  const u = req.session.user;
  const isPengurus = ['admin', 'bendahara', 'sekretaris'].includes(u.role);
  const isSekret = ['admin', 'sekretaris'].includes(u.role);
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get();
  const rtId = scopeRt(req);
  const rtBind = [rtId, rtId];
  const gabungan = rtId == null;

  const asetList = db.prepare(`
    SELECT a.*, rt.kode AS rt_kode FROM aset a
    LEFT JOIN rt ON rt.id = a.rt_id
    WHERE (? IS NULL OR a.rt_id = ?)
    ORDER BY COALESCE(rt.kode, 'ZZ'), a.nama COLLATE NOCASE
  `).all(...rtBind);

  const jumlah = db.prepare('SELECT COALESCE(SUM(jumlah),0) s FROM aset WHERE (? IS NULL OR rt_id = ?)').get(...rtBind).s;
  const kond = db.prepare('SELECT kondisi, SUM(jumlah) s FROM aset WHERE (? IS NULL OR rt_id = ?) GROUP BY kondisi').all(...rtBind);
  const get = (k) => (kond.find(x => x.kondisi === k) || { s: 0 }).s;
  const dipinjam = db.prepare(`
    SELECT COUNT(*) c FROM aset_pinjam p LEFT JOIN aset a ON a.id = p.aset_id
    WHERE p.status='Dipinjam' AND (? IS NULL OR a.rt_id = ?)`).get(...rtBind).c;
  const stats = { unit: jumlah, item: asetList.length, baik: get('Baik'), ringan: get('Rusak Ringan'), berat: get('Rusak Berat'), dipinjam };

  let pinjams;
  if (isPengurus) {
    pinjams = db.prepare(`
      SELECT p.*, a.nama AS aset_nama, a.rt_id AS aset_rt, rt.kode AS rt_kode FROM aset_pinjam p
      LEFT JOIN aset a ON a.id = p.aset_id
      LEFT JOIN rt ON rt.id = a.rt_id
      WHERE (? IS NULL OR a.rt_id = ?)
      ORDER BY CASE p.status WHEN 'Dipinjam' THEN 0 ELSE 1 END, p.tanggal_pinjam DESC, p.id DESC
    `).all(...rtBind);
  } else {
    pinjams = db.prepare(`
      SELECT p.*, a.nama AS aset_nama, a.rt_id AS aset_rt, rt.kode AS rt_kode FROM aset_pinjam p
      LEFT JOIN aset a ON a.id = p.aset_id
      LEFT JOIN rt ON rt.id = a.rt_id
      WHERE (p.kk_id = ? OR p.peminjam = ?)
      ORDER BY p.tanggal_pinjam DESC, p.id DESC
    `).all(u.kk_id == null ? -1 : u.kk_id, u.nama);
  }

  res.render('aset/index', {
    title: 'Inventaris Aset',
    settings, asetList, stats, pinjams, isPengurus, isSekret,
    KONDISI, KATEGORI_ASET, today: H.today(),
    rtId, gabungan, isRw: isRwAdmin(u),
  });
};

// POST /aset/tambah (admin + sekretaris) — rt_id otomatis utk pengurus RT,
// pengurus RW tanpa filter wajib memilih RT
exports.postTambah = (req, res) => {
  const u = req.session.user;
  const nama = String(req.body.nama || '').trim();
  if (!nama) return flashBack(res, 'Nama aset wajib diisi.', '/aset');
  const rt_id = rtBaru(req, req.body.rt_id);
  if (rt_id == null) return flashBack(res, 'Pilih RT pemilik aset terlebih dahulu.', '/aset');
  const kategori = String(req.body.kategori || '').trim() || 'Lain';
  const jumlah = Math.max(1, parseInt(req.body.jumlah, 10) || 1);
  const kondisi = KONDISI.includes(String(req.body.kondisi)) ? String(req.body.kondisi) : 'Baik';
  const tahun_perolehan = String(req.body.tahun_perolehan || '').trim() || null;
  const keterangan = String(req.body.keterangan || '').trim() || null;
  db.prepare('INSERT INTO aset (rt_id, nama, kategori, jumlah, kondisi, tahun_perolehan, keterangan) VALUES (?,?,?,?,?,?,?)')
    .run(rt_id, nama, kategori, jumlah, kondisi, tahun_perolehan, keterangan);
  return flashBack(res, 'Aset "' + nama + '" berhasil ditambahkan.', '/aset');
};

// POST /aset/edit/:id (admin + sekretaris, hanya aset dalam scope RT)
exports.postEdit = (req, res) => {
  const u = req.session.user;
  const a = db.prepare('SELECT * FROM aset WHERE id=?').get(req.params.id);
  if (!a) return flashBack(res, 'Aset tidak ditemukan.', '/aset');
  if (!inRtScope(u, a.rt_id)) return denyRt(res, 'Anda hanya dapat mengubah aset milik RT Anda sendiri.');
  const nama = String(req.body.nama || '').trim() || a.nama;
  const kategori = String(req.body.kategori || '').trim() || a.kategori;
  const jumlah = Math.max(1, parseInt(req.body.jumlah, 10) || a.jumlah);
  const kondisi = KONDISI.includes(String(req.body.kondisi)) ? String(req.body.kondisi) : a.kondisi;
  const tahun_perolehan = String(req.body.tahun_perolehan || '').trim() || null;
  const keterangan = String(req.body.keterangan || '').trim() || null;
  db.prepare('UPDATE aset SET nama=?, kategori=?, jumlah=?, kondisi=?, tahun_perolehan=?, keterangan=? WHERE id=?')
    .run(nama, kategori, jumlah, kondisi, tahun_perolehan, keterangan, a.id);
  return flashBack(res, 'Aset berhasil diperbarui.', '/aset');
};

// POST /aset/hapus/:id (admin + sekretaris, hanya aset dalam scope RT)
exports.postHapus = (req, res) => {
  const u = req.session.user;
  const a = db.prepare('SELECT * FROM aset WHERE id=?').get(req.params.id);
  if (!a) return flashBack(res, 'Aset tidak ditemukan.', '/aset');
  if (!inRtScope(u, a.rt_id)) return denyRt(res, 'Anda hanya dapat menghapus aset milik RT Anda sendiri.');
  // Riwayat peminjaman ikut terhapus karena FK aset_id
  db.prepare('DELETE FROM aset_pinjam WHERE aset_id=?').run(a.id);
  db.prepare('DELETE FROM aset WHERE id=?').run(a.id);
  return flashBack(res, 'Aset "' + a.nama + '" beserta riwayat peminjamannya dihapus.', '/aset');
};

// POST /aset/pinjam (semua role) — hanya aset RT dalam scope peminjam
exports.postPinjam = (req, res) => {
  const u = req.session.user;
  const a = db.prepare('SELECT * FROM aset WHERE id=?').get(req.body.aset_id);
  if (!a) return flashBack(res, 'Pilih aset yang ingin dipinjam.', '/aset');
  const rtId = scopeRt(req);
  if (rtId != null && a.rt_id != null && Number(a.rt_id) !== Number(rtId)) {
    return denyRt(res, 'Aset tersebut bukan milik RT Anda.');
  }
  const tanggal_pinjam = String(req.body.tanggal_pinjam || '').trim() || H.today();
  const catatan = String(req.body.catatan || '').trim() || null;
  db.prepare('INSERT INTO aset_pinjam (aset_id, kk_id, peminjam, tanggal_pinjam, status, catatan) VALUES (?,?,?,?,?,?)')
    .run(a.id, u.kk_id == null ? null : u.kk_id, u.nama, tanggal_pinjam, 'Dipinjam', catatan);
  return flashBack(res, 'Peminjaman "' + a.nama + '" tercatat. Silakan konfirmasi ke pengurus.', '/aset');
};

// POST /aset/kembali/:id (pengurus, hanya peminjaman aset RT scope)
exports.postKembali = (req, res) => {
  const u = req.session.user;
  const p = db.prepare('SELECT * FROM aset_pinjam WHERE id=?').get(req.params.id);
  if (!p) return flashBack(res, 'Data peminjaman tidak ditemukan.', '/aset');
  const asetRt = (db.prepare('SELECT rt_id FROM aset WHERE id=?').get(p.aset_id) || {}).rt_id;
  if (!inRtScope(u, asetRt)) return denyRt(res, 'Anda hanya dapat mencatat pengembalian aset milik RT Anda.');
  if (p.status === 'Kembali') return flashBack(res, 'Peminjaman sudah berstatus Kembali.', '/aset');
  db.prepare("UPDATE aset_pinjam SET status='Kembali', tanggal_kembali=? WHERE id=?").run(H.today(), p.id);
  return flashBack(res, 'Peminjaman dicatat sebagai Kembali.', '/aset');
};

// GET /aset/export.csv (pengurus) — inventaris sesuai scope RT
exports.exportCsv = (req, res) => {
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get();
  const rtId = scopeRt(req);
  const rows = db.prepare(`
    SELECT a.*, rt.kode AS rt_kode FROM aset a
    LEFT JOIN rt ON rt.id = a.rt_id
    WHERE (? IS NULL OR a.rt_id = ?)
    ORDER BY COALESCE(rt.kode, 'ZZ'), a.nama COLLATE NOCASE
  `).all(rtId, rtId);
  const wilayah = rtId ? (db.prepare('SELECT kode FROM rt WHERE id=?').get(rtId) || {}).kode || 'RT'
    : (settings.nama_rw || 'Seluruh RW');
  const data = [['Inventaris Aset — ' + wilayah]];
  data.push(['RT', 'Nama Aset', 'Kategori', 'Jumlah', 'Kondisi', 'Tahun Perolehan', 'Keterangan']);
  for (const a of rows) data.push([a.rt_kode || '-', a.nama, a.kategori || '', a.jumlah, a.kondisi, a.tahun_perolehan || '', a.keterangan || '']);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=inventaris-aset.csv');
  res.send(H.toCsv(data));
};

// Apakah baris aset milik RT boleh dikelola user ini?
function inRtScope(u, rowRtId) {
  if (isRwAdmin(u)) return true;
  const own = u.role === 'warga' ? rtDariKk(u.kk_id) : (u.rt_id || null);
  return own != null && rowRtId != null && Number(rowRtId) === Number(own);
}
