const db = require('../config/db');
const H = require('../utils/helpers');

const JENIS = ['L', 'P'];
const KEPENDUDUKAN = ['Tetap', 'Kontrak', 'Kos'];
const STATUS_KELUARGA = ['Kepala Keluarga', 'Istri', 'Anak', 'Famili Lain', 'Kontrak/Kos'];

function flash(res, msg) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
}

function aksesDitolak(res, pesan) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: pesan || 'Data ini berada di luar RT Anda.' });
}

// Scope RT aktif untuk permintaan ini (pengurus RT -> rt_id-nya; RW admin -> filter/null)
function rtBind(req) {
  const rtId = H.scopeRt(req);
  return [rtId, rtId];
}

// Warga + KK-nya, dengan cek scope: { w } atau { err: 'notfound'|'forbidden' }
function wargaDalamScope(req, id) {
  const w = db.prepare('SELECT w.*, k.rt_id FROM warga w JOIN kk k ON k.id = w.kk_id WHERE w.id = ?').get(id);
  if (!w) return { err: 'notfound' };
  const rtId = H.scopeRt(req);
  if (rtId != null && Number(w.rt_id) !== Number(rtId)) return { err: 'forbidden' };
  return { w };
}

function umur(tanggal_lahir) {
  if (!tanggal_lahir) return null;
  const d = new Date(String(tanggal_lahir).replace(' ', 'T'));
  if (isNaN(d)) return null;
  return Math.floor((Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000));
}

// GET /warga : daftar seluruh warga
exports.index = (req, res) => {
  const q = String(req.query.q || '').trim();
  const jk = JENIS.includes(req.query.jk) ? req.query.jk : '';
  const kependudukan = KEPENDUDUKAN.includes(req.query.kependudukan) ? req.query.kependudukan : '';
  const hanyaAktif = req.query.semua !== '1'; // default hanya KK Aktif
  const bind = rtBind(req);

  let sql = `
    SELECT w.*, k.blok, k.nomor_kk, k.status_hunian, k.status_keluarga, r.kode AS rt_kode
    FROM warga w
    JOIN kk k ON k.id = w.kk_id
    LEFT JOIN rt r ON r.id = k.rt_id
    WHERE 1 = 1 AND (? IS NULL OR k.rt_id = ?)`;
  const args = [...bind];
  if (hanyaAktif) { sql += " AND k.status_keluarga = 'Aktif'"; }
  if (jk) { sql += ' AND w.jenis_kelamin = ?'; args.push(jk); }
  if (kependudukan) { sql += ' AND w.status_kependudukan = ?'; args.push(kependudukan); }
  if (q) {
    sql += ' AND (w.nama LIKE ? OR w.nik LIKE ? OR k.blok LIKE ?)';
    const like = '%' + q + '%';
    args.push(like, like, like);
  }
  sql += ' ORDER BY k.blok, w.nama';
  const rows = db.prepare(sql).all(...args);
  const daftar = rows.map((w) => ({ ...w, _umur: umur(w.tanggal_lahir) }));

  res.render('warga/index', {
    title: 'Data Warga',
    daftar,
    q, jk, kependudukan, hanyaAktif,
    JENIS, KEPENDUDUKAN,
    total: daftar.length,
    dapatTulis: req.session.user.role === 'admin' || req.session.user.role === 'sekretaris',
  });
};

// GET /warga/detail/:id -> id = id KK : profil lengkap satu KK
exports.detail = (req, res) => {
  const rtId = H.scopeRt(req);
  const kk = db.prepare('SELECT k.*, r.kode AS rt_kode FROM kk k LEFT JOIN rt r ON r.id = k.rt_id WHERE k.id = ?').get(req.params.id);
  if (!kk) { flash(res, 'Data KK tidak ditemukan.'); return res.redirect('/warga'); }
  if (rtId != null && Number(kk.rt_id) !== Number(rtId)) return aksesDitolak(res);

  const rows = db.prepare(`
    SELECT * FROM warga WHERE kk_id = ?
    ORDER BY CASE status_keluarga WHEN 'Kepala Keluarga' THEN 0 WHEN 'Istri' THEN 1 ELSE 2 END, nama`).all(kk.id);
  const anggota = rows.map((w) => ({ ...w, _umur: umur(w.tanggal_lahir) }));

  let laki = 0, perempuan = 0, balita = 0, lansia = 0;
  anggota.forEach((w) => {
    if (w.jenis_kelamin === 'L') laki++; else perempuan++;
    if (w._umur != null) {
      if (w._umur < 5) balita++;
      if (w._umur >= 60) lansia++;
    }
  });
  const stats = { jumlah: anggota.length, laki, perempuan, balita, lansia };

  res.render('warga/detail', { title: 'Profil Warga — ' + kk.blok, kk, anggota, stats });
};

// Daftar KK yang boleh dipilih sesuai scope RT
function daftarKKaktif(req, tambahId) {
  const bind = rtBind(req);
  const base = `SELECT k.id, k.nomor_kk, k.blok, r.kode AS rt_kode FROM kk k
    LEFT JOIN rt r ON r.id = k.rt_id
    WHERE`;
  if (tambahId != null) {
    return db.prepare(`${base} (k.status_keluarga='Aktif' OR k.id=?) AND (? IS NULL OR k.rt_id = ?) ORDER BY k.blok`).all(tambahId, ...bind);
  }
  return db.prepare(`${base} k.status_keluarga='Aktif' AND (? IS NULL OR k.rt_id = ?) ORDER BY k.blok`).all(...bind);
}

// Cek apakah kk_id termasuk scope; null jika tidak ada/tidak boleh
function kkDalamScopeId(req, id) {
  const rtId = H.scopeRt(req);
  const kk = db.prepare('SELECT id FROM kk WHERE id = ? AND (? IS NULL OR rt_id = ?)').get(id, rtId, rtId);
  return kk ? kk.id : null;
}

// GET /warga/tambah?kk_id= & GET /warga/edit/:id
exports.formTambah = (req, res) => {
  const daftarKK = daftarKKaktif(req);
  const kk_id = String(req.query.kk_id || '');
  res.render('warga/form', {
    title: 'Tambah Warga', w: null, kk_id, daftarKK,
    JENIS, KEPENDUDUKAN, STATUS_KELUARGA,
  });
};

exports.formEdit = (req, res) => {
  const { w, err } = wargaDalamScope(req, req.params.id);
  if (err === 'notfound') { flash(res, 'Data warga tidak ditemukan.'); return res.redirect('/warga'); }
  if (err === 'forbidden') return aksesDitolak(res);
  const daftarKK = daftarKKaktif(req, w.kk_id);
  res.render('warga/form', {
    title: 'Edit Warga', w, kk_id: String(w.kk_id), daftarKK,
    JENIS, KEPENDUDUKAN, STATUS_KELUARGA,
  });
};

function bacaBody(b) {
  return {
    kk_id: parseInt(b.kk_id, 10) || 0,
    nik: String(b.nik || '').trim(),
    nama: String(b.nama || '').trim(),
    tempat_lahir: String(b.tempat_lahir || '').trim(),
    tanggal_lahir: String(b.tanggal_lahir || '').trim(),
    jenis_kelamin: JENIS.includes(b.jenis_kelamin) ? b.jenis_kelamin : 'L',
    agama: String(b.agama || '').trim() || 'Islam',
    pekerjaan: String(b.pekerjaan || '').trim(),
    status_keluarga: STATUS_KELUARGA.includes(b.status_keluarga) ? b.status_keluarga : 'Anak',
    whatsapp: String(b.whatsapp || '').trim(),
    status_kependudukan: KEPENDUDUKAN.includes(b.status_kependudukan) ? b.status_kependudukan : 'Tetap',
    catatan: String(b.catatan || '').trim(),
  };
}

// POST /warga/tambah
exports.tambah = (req, res) => {
  const d = bacaBody(req.body);
  if (!d.kk_id || kkDalamScopeId(req, d.kk_id) == null) {
    if (!d.kk_id) { flash(res, 'Pilih KK terlebih dahulu.'); return res.redirect('/warga/tambah'); }
    return aksesDitolak(res, 'KK tujuan berada di luar RT Anda.');
  }
  if (!d.nama) { flash(res, 'Nama wajib diisi.'); return res.redirect('/warga/tambah?kk_id=' + d.kk_id); }
  if (!/^\d{16}$/.test(d.nik)) { flash(res, 'NIK harus tepat 16 digit angka.'); return res.redirect('/warga/tambah?kk_id=' + d.kk_id); }
  if (db.prepare('SELECT id FROM warga WHERE nik = ?').get(d.nik)) { flash(res, 'NIK ' + d.nik + ' sudah terdaftar.'); return res.redirect('/warga/tambah?kk_id=' + d.kk_id); }
  db.prepare(`INSERT INTO warga (kk_id, nik, nama, tempat_lahir, tanggal_lahir, jenis_kelamin, agama,
              pekerjaan, status_keluarga, whatsapp, status_kependudukan, catatan)
              VALUES (@kk_id, @nik, @nama, @tempat_lahir, @tanggal_lahir, @jenis_kelamin, @agama,
              @pekerjaan, @status_keluarga, @whatsapp, @status_kependudukan, @catatan)`).run(d);
  flash(res, 'Warga ' + d.nama + ' berhasil ditambahkan.');
  res.redirect('/warga/detail/' + d.kk_id);
};

// POST /warga/edit/:id
exports.edit = (req, res) => {
  const { w, err } = wargaDalamScope(req, req.params.id);
  if (err === 'notfound') { flash(res, 'Data warga tidak ditemukan.'); return res.redirect('/warga'); }
  if (err === 'forbidden') return aksesDitolak(res);
  const d = bacaBody(req.body);
  if (!d.kk_id || kkDalamScopeId(req, d.kk_id) == null) {
    if (!d.kk_id) { flash(res, 'Pilih KK terlebih dahulu.'); return res.redirect('/warga/edit/' + w.id); }
    return aksesDitolak(res, 'KK tujuan berada di luar RT Anda.');
  }
  if (!d.nama) { flash(res, 'Nama wajib diisi.'); return res.redirect('/warga/edit/' + w.id); }
  if (!/^\d{16}$/.test(d.nik)) { flash(res, 'NIK harus tepat 16 digit angka.'); return res.redirect('/warga/edit/' + w.id); }
  if (db.prepare('SELECT id FROM warga WHERE nik = ? AND id != ?').get(d.nik, w.id)) {
    flash(res, 'NIK ' + d.nik + ' sudah dipakai warga lain.');
    return res.redirect('/warga/edit/' + w.id);
  }
  db.prepare(`UPDATE warga SET kk_id=@kk_id, nik=@nik, nama=@nama, tempat_lahir=@tempat_lahir,
              tanggal_lahir=@tanggal_lahir, jenis_kelamin=@jenis_kelamin, agama=@agama,
              pekerjaan=@pekerjaan, status_keluarga=@status_keluarga, whatsapp=@whatsapp,
              status_kependudukan=@status_kependudukan, catatan=@catatan WHERE id = ?`).run(d, w.id);
  flash(res, 'Data ' + d.nama + ' berhasil diperbarui.');
  res.redirect('/warga/detail/' + d.kk_id);
};

// POST /warga/hapus/:id
exports.hapus = (req, res) => {
  const { w, err } = wargaDalamScope(req, req.params.id);
  if (err === 'notfound') { flash(res, 'Data warga tidak ditemukan.'); return res.redirect('/warga'); }
  if (err === 'forbidden') return aksesDitolak(res);
  db.prepare('DELETE FROM warga WHERE id = ?').run(w.id);
  flash(res, 'Warga ' + w.nama + ' telah dihapus.');
  res.redirect('/warga/detail/' + w.kk_id);
};
