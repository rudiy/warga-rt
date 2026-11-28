const db = require('../config/db');
const H = require('../utils/helpers');
const wa = require('../utils/wa');

const KATEGORI = ['Lingkungan', 'Infrastruktur', 'Keamanan', 'Kebersihan', 'Lain'];
const STATUS = ['Menunggu', 'Dikerjakan', 'Selesai'];
const TIPE = ['Pengumuman', 'Agenda'];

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

// Pengurus tingkat RW = role admin tanpa rt_id (melihat seluruh RT)
function isRwAdmin(u) {
  return u.role === 'admin' && !u.rt_id;
}

// Scope RT untuk query: H.scopeRt(req), dengan penyesuaian warga -> RT dari kk-nya
function scopeRt(req) {
  const u = req.session.user;
  if (u.role === 'warga') return rtDariKk(u.kk_id);
  return H.scopeRt(req);
}

// Apakah baris milik RT `rowRtId` boleh dikelola user ini?
// - pengurus RW: semua RT + pengumuman tingkat RW (rt_id NULL)
// - pengurus RT: hanya RT-nya sendiri
function inRtScope(u, rowRtId) {
  if (isRwAdmin(u)) return true;
  const own = u.role === 'warga' ? rtDariKk(u.kk_id) : (u.rt_id || null);
  return own != null && rowRtId != null && Number(rowRtId) === Number(own);
}

// RT asal sebuah aduan: dari KK pelapor, jika tidak ada dari RT akun pelapor
function rtAduan(aduanId) {
  const r = db.prepare(`
    SELECT COALESCE(k.rt_id, usr.rt_id) rt_id FROM aduan a
    LEFT JOIN kk k ON k.id = a.kk_id
    LEFT JOIN users usr ON usr.id = a.user_id
    WHERE a.id = ?
  `).get(aduanId);
  return r ? r.rt_id || null : null;
}

// GET /aduan — dua tab: Pengumuman & Agenda, Aduan Warga
exports.getIndex = (req, res) => {
  const u = req.session.user;
  const isPengurus = ['admin', 'bendahara', 'sekretaris'].includes(u.role);
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get();

  // Scope RT: pengurus RW tanpa filter = gabungan semua RT (gabungan = true)
  const rtId = scopeRt(req);
  const rtBind = [rtId, rtId];
  const gabungan = rtId == null;

  // Pengumuman: milik RT tsb + pengumuman tingkat RW (rt_id NULL) selalu terlihat
  const pengumuman = db.prepare(`
    SELECT p.*, rt.kode AS rt_kode FROM pengumuman p
    LEFT JOIN rt ON rt.id = p.rt_id
    WHERE (? IS NULL OR p.rt_id = ? OR p.rt_id IS NULL)
    ORDER BY COALESCE(p.tanggal_acara, date(p.created_at)) DESC, p.created_at DESC
  `).all(...rtBind);

  const filter = STATUS.includes(String(req.query.status || '')) ? String(req.query.status) : '';
  const aktifTab = String(req.query.tab || '') === 'aduan' || filter ? 'aduan' : 'pengumuman';

  let aduanList;
  if (isPengurus) {
    aduanList = db.prepare(`
      SELECT a.*, kk.blok, usr.nama AS pelapor, rt.kode AS rt_kode
      FROM aduan a
      LEFT JOIN kk ON kk.id = a.kk_id
      LEFT JOIN users usr ON usr.id = a.user_id
      LEFT JOIN rt ON rt.id = COALESCE(kk.rt_id, usr.rt_id)
      WHERE (? = '' OR a.status = ?) AND (? IS NULL OR kk.rt_id = ? OR usr.rt_id = ?)
      ORDER BY CASE a.status WHEN 'Menunggu' THEN 0 WHEN 'Dikerjakan' THEN 1 ELSE 2 END, a.created_at DESC
    `).all(filter, filter, rtId, rtId, rtId);
  } else {
    aduanList = db.prepare(`
      SELECT a.*, kk.blok, usr.nama AS pelapor, rt.kode AS rt_kode
      FROM aduan a
      LEFT JOIN kk ON kk.id = a.kk_id
      LEFT JOIN users usr ON usr.id = a.user_id
      LEFT JOIN rt ON rt.id = COALESCE(kk.rt_id, usr.rt_id)
      WHERE (a.kk_id = ? OR a.user_id = ?) AND (? = '' OR a.status = ?)
      ORDER BY a.created_at DESC
    `).all(u.kk_id == null ? -1 : u.kk_id, u.id, filter, filter);
  }

  const aduanMenunggu = isPengurus
    ? db.prepare(`
        SELECT COUNT(*) c FROM aduan a
        LEFT JOIN kk ON kk.id = a.kk_id
        LEFT JOIN users usr ON usr.id = a.user_id
        WHERE a.status = 'Menunggu' AND (? IS NULL OR kk.rt_id = ? OR usr.rt_id = ?)
      `).get(rtId, rtId, rtId).c
    : 0;

  res.render('aduan/index', {
    title: 'Pengumuman & Aduan',
    settings, pengumuman, aduanList, filter, aktifTab, isPengurus, aduanMenunggu,
    KATEGORI, STATUS, TIPE, rtId, gabungan, isRw: isRwAdmin(u), rtKode: rtId ? ((db.prepare('SELECT kode FROM rt WHERE id=?').get(rtId) || {}).kode || null) : null,
  });
};

// POST /aduan/pengumuman/tambah (pengurus) — rt_id mengikuti scope,
// pengurus RW tanpa filter memilih RT tujuan atau seluruh RW
exports.postPengumumanTambah = (req, res) => {
  const u = req.session.user;
  const judul = String(req.body.judul || '').trim();
  const isi = String(req.body.isi || '').trim();
  const tipe = TIPE.includes(String(req.body.tipe)) ? String(req.body.tipe) : 'Pengumuman';
  const tanggal_acara = String(req.body.tanggal_acara || '').trim() || null;
  const jam = String(req.body.jam || '').trim() || null;
  const lokasi = String(req.body.lokasi || '').trim() || null;
  if (!judul || !isi) return flashBack(res, 'Judul dan isi pengumuman wajib diisi.', '/aduan');

  let rt_id = scopeRt(req); // pengurus RT = RT sendiri; pengurus RW = filter terpilih
  if (rt_id == null) {
    if (req.body.rw_all) {
      rt_id = null; // pengumuman tingkat RW untuk semua RT
    } else {
      rt_id = parseInt(String(req.body.rt_id || ''), 10) || null;
      if (!rt_id || !db.prepare('SELECT id FROM rt WHERE id=? AND aktif=1').get(rt_id)) {
        return flashBack(res, 'Pilih RT tujuan atau centang "Untuk seluruh RW (semua RT)".', '/aduan');
      }
    }
  }

  const pengumumanId = db.prepare('INSERT INTO pengumuman (rt_id, tipe, judul, isi, tanggal_acara, jam, lokasi, user_id) VALUES (?,?,?,?,?,?,?,?)')
    .run(rt_id, tipe, judul, isi, tanggal_acara, jam, lokasi, u.id).lastInsertRowid;
  const asal = rt_id == null ? 'seluruh RW' : ((db.prepare('SELECT kode FROM rt WHERE id=?').get(rt_id) || {}).kode || 'RT');
  if (req.body.wa_blast) {
    const c = wa.cfg();
    if (!c.enabled) return flashBack(res, tipe + ' disimpan, tapi WhatsApp belum aktif (Pengaturan › Notifikasi WhatsApp) — pengumuman TIDAK dikirim ke WA.', '/aduan?tab=pengumuman');
    const base = process.env.APP_URL || (req.protocol + '://' + req.get('host'));
    wa.kirimBlast(pengumumanId, base).catch((e) => console.error('Blast WA:', e.message));
    return flashBack(res, tipe + ' berhasil ditambahkan untuk ' + asal + '. Blast WA berjalan di latar belakang — pantau di Pengaturan › Log WhatsApp.', '/aduan?tab=pengumuman');
  }
  return flashBack(res, tipe + ' berhasil ditambahkan untuk ' + asal + '.', '/aduan?tab=pengumuman');
};

// POST /aduan/pengumuman/edit/:id (pengurus, hanya RT scope-nya)
exports.postPengumumanEdit = (req, res) => {
  const u = req.session.user;
  const p = db.prepare('SELECT * FROM pengumuman WHERE id=?').get(req.params.id);
  if (!p) return flashBack(res, 'Pengumuman tidak ditemukan.', '/aduan');
  if (!inRtScope(u, p.rt_id)) return denyRt(res, 'Anda hanya dapat mengubah pengumuman RT Anda sendiri.');
  const judul = String(req.body.judul || '').trim() || p.judul;
  const isi = String(req.body.isi || '').trim() || p.isi;
  const tipe = TIPE.includes(String(req.body.tipe)) ? String(req.body.tipe) : p.tipe;
  const tanggal_acara = String(req.body.tanggal_acara || '').trim() || null;
  const jam = String(req.body.jam || '').trim() || null;
  const lokasi = String(req.body.lokasi || '').trim() || null;
  db.prepare('UPDATE pengumuman SET tipe=?, judul=?, isi=?, tanggal_acara=?, jam=?, lokasi=? WHERE id=?')
    .run(tipe, judul, isi, tanggal_acara, jam, lokasi, p.id);
  return flashBack(res, tipe + ' berhasil diperbarui.', '/aduan?tab=pengumuman');
};

// POST /aduan/pengumuman/hapus/:id (pengurus, hanya RT scope-nya)
exports.postPengumumanHapus = (req, res) => {
  const u = req.session.user;
  const p = db.prepare('SELECT * FROM pengumuman WHERE id=?').get(req.params.id);
  if (!p) return flashBack(res, 'Pengumuman tidak ditemukan.', '/aduan');
  if (!inRtScope(u, p.rt_id)) return denyRt(res, 'Anda hanya dapat menghapus pengumuman RT Anda sendiri.');
  db.prepare('DELETE FROM pengumuman WHERE id=?').run(p.id);
  return flashBack(res, 'Pengumuman berhasil dihapus.', '/aduan?tab=pengumuman');
};

// POST /aduan/buat (semua role) — multer file 'foto' opsional
exports.postBuat = (req, res) => {
  const u = req.session.user;
  const judul = String(req.body.judul || '').trim();
  const isi = String(req.body.isi || '').trim();
  const kategori = KATEGORI.includes(String(req.body.kategori)) ? String(req.body.kategori) : 'Lain';
  if (!judul || !isi) return flashBack(res, 'Judul dan isi aduan wajib diisi.', '/aduan?tab=aduan');
  const foto_url = req.file ? H.saveUpload(req.file) : '';
  db.prepare('INSERT INTO aduan (kk_id, user_id, judul, isi, kategori, foto_url) VALUES (?,?,?,?,?,?)')
    .run(u.kk_id == null ? null : u.kk_id, u.id, judul, isi, kategori, foto_url);
  return flashBack(res, 'Aduan berhasil dikirim. Terima kasih atas partisipasi Anda.', '/aduan?tab=aduan');
};

// POST /aduan/reply/:id (admin + sekretaris + bendahara) — hanya aduan RT scope
exports.postReply = (req, res) => {
  const u = req.session.user;
  const a = db.prepare('SELECT * FROM aduan WHERE id=?').get(req.params.id);
  if (!a) return flashBack(res, 'Aduan tidak ditemukan.', '/aduan?tab=aduan');
  if (!inRtScope(u, rtAduan(a.id))) {
    return denyRt(res, 'Anda hanya dapat membalas aduan dari RT Anda sendiri.');
  }
  const status = STATUS.includes(String(req.body.status)) ? String(req.body.status) : a.status;
  const balasan = String(req.body.balasan || '').trim();
  if (!balasan && status === a.status) return flashBack(res, 'Isi balasan atau ubah status aduan.', '/aduan?tab=aduan');
  db.prepare(`
    UPDATE aduan SET status=?, balasan=?, replied_by=?, replied_at=datetime('now','localtime') WHERE id=?
  `).run(status, balasan || a.balasan, u.id, a.id);
  return flashBack(res, 'Balasan aduan tersimpan.', '/aduan?tab=aduan');
};

// POST /aduan/hapus/:id (pemilik warga atau admin RT scope)
exports.postHapus = (req, res) => {
  const u = req.session.user;
  const a = db.prepare('SELECT * FROM aduan WHERE id=?').get(req.params.id);
  if (!a) return flashBack(res, 'Aduan tidak ditemukan.', '/aduan?tab=aduan');
  const pemilik = (a.user_id != null && a.user_id === u.id) ||
    (u.kk_id != null && a.kk_id != null && a.kk_id === u.kk_id);
  if (u.role === 'admin' && !inRtScope(u, rtAduan(a.id))) {
    return denyRt(res, 'Anda hanya dapat menghapus aduan dari RT Anda sendiri.');
  }
  if (u.role !== 'admin' && !pemilik) {
    return denyRt(res, 'Anda hanya dapat menghapus aduan Anda sendiri.');
  }
  db.prepare('DELETE FROM aduan WHERE id=?').run(a.id);
  return flashBack(res, 'Aduan berhasil dihapus.', '/aduan?tab=aduan');
};

// GET /aduan/export.csv (pengurus) — rekap aduan sesuai scope RT
exports.exportCsv = (req, res) => {
  const u = req.session.user;
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get();
  const rtId = scopeRt(req);
  const filter = STATUS.includes(String(req.query.status || '')) ? String(req.query.status) : '';
  const rows = db.prepare(`
    SELECT a.*, kk.blok, usr.nama AS pelapor, rt.kode AS rt_kode
    FROM aduan a
    LEFT JOIN kk ON kk.id = a.kk_id
    LEFT JOIN users usr ON usr.id = a.user_id
    LEFT JOIN rt ON rt.id = COALESCE(kk.rt_id, usr.rt_id)
    WHERE (? = '' OR a.status = ?) AND (? IS NULL OR kk.rt_id = ? OR usr.rt_id = ?)
    ORDER BY a.created_at DESC
  `).all(filter, filter, rtId, rtId, rtId);
  const wilayah = rtId ? (db.prepare('SELECT kode FROM rt WHERE id=?').get(rtId) || {}).kode || 'RT'
    : (settings.nama_rw || 'Seluruh RW');
  const data = [['Rekap Aduan Warga — ' + wilayah]];
  data.push(['Tanggal', 'RT', 'Pelapor', 'Blok', 'Kategori', 'Judul', 'Status', 'Balasan']);
  for (const a of rows) {
    data.push([a.created_at, a.rt_kode || 'RW', a.pelapor || 'Warga', a.blok || '-', a.kategori, a.judul, a.status, a.balasan || '']);
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=rekap-aduan.csv');
  res.send(H.toCsv(data));
};
