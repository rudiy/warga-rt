const db = require('../config/db');
const H = require('../utils/helpers');

const HUNIAN = ['Tetap', 'Kontrak', 'Kos'];

function flash(res, msg) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
}

function aksesDitolak(res, pesan) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: pesan || 'Data KK ini berada di luar RT Anda.' });
}

// Ambil KK sekaligus cek scope RT: { kk } jika boleh diakses, { err: 'notfound'|'forbidden' }
function kkDalamScope(req, id) {
  const kk = db.prepare('SELECT * FROM kk WHERE id = ?').get(id);
  if (!kk) return { err: 'notfound' };
  const rtId = H.scopeRt(req);
  if (rtId != null && Number(kk.rt_id) !== Number(rtId)) return { err: 'forbidden' };
  return { kk };
}

// RT tujuan untuk penulisan KK: pengurus RT / RW admin dengan filter -> scope;
// RW admin tanpa filter -> pilihan pada form (harus RT aktif yang valid).
function rtTujuan(req, posted) {
  const rtId = H.scopeRt(req);
  if (rtId != null) return rtId; // pengurus RT: selalu RT sendiri (abaikan rt_id kiriman)
  const p = parseInt(posted, 10);
  if (!p) return null;
  const rt = db.prepare('SELECT id FROM rt WHERE id = ? AND aktif = 1').get(p);
  return rt ? rt.id : null;
}

// GET /kk : daftar KK + jumlah anggota + nama kepala keluarga
exports.index = (req, res) => {
  const q = String(req.query.q || '').trim();
  const hunian = HUNIAN.includes(req.query.hunian) ? req.query.hunian : '';
  const rtId = H.scopeRt(req);
  const rtBind = [rtId, rtId];

  let sql = `
    SELECT k.*, r.kode AS rt_kode,
      (SELECT COUNT(*) FROM warga w WHERE w.kk_id = k.id) AS jumlah,
      (SELECT w.nama FROM warga w WHERE w.kk_id = k.id AND w.status_keluarga = 'Kepala Keluarga' LIMIT 1) AS nama_kapala
    FROM kk k
    LEFT JOIN rt r ON r.id = k.rt_id
    WHERE 1 = 1 AND (? IS NULL OR k.rt_id = ?)`;
  const args = [...rtBind];
  if (hunian) { sql += ' AND k.status_hunian = ?'; args.push(hunian); }
  if (q) {
    sql += ` AND (k.nomor_kk LIKE ? OR k.blok LIKE ? OR k.alamat LIKE ?
            OR EXISTS (SELECT 1 FROM warga w WHERE w.kk_id = k.id AND w.status_keluarga = 'Kepala Keluarga' AND w.nama LIKE ?))`;
    const like = '%' + q + '%';
    args.push(like, like, like, like);
  }
  sql += ' ORDER BY k.blok, k.nomor_kk';
  const daftar = db.prepare(sql).all(...args);

  res.render('kk/index', {
    title: 'Data Kartu Keluarga',
    daftar,
    q,
    hunian,
    HUNIAN,
    totalKK: daftar.length,
  });
};

// GET /kk/tambah & GET /kk/edit/:id -> satu form (kk null untuk tambah)
exports.formTambah = (req, res) => {
  res.render('kk/form', { title: 'Tambah Kartu Keluarga', kk: null, HUNIAN });
};

exports.formEdit = (req, res) => {
  const { kk, err } = kkDalamScope(req, req.params.id);
  if (err === 'notfound') { flash(res, 'Data KK tidak ditemukan.'); return res.redirect('/kk'); }
  if (err === 'forbidden') return aksesDitolak(res);
  res.render('kk/form', { title: 'Edit Kartu Keluarga', kk, HUNIAN });
};

function bacaBody(b) {
  return {
    nomor_kk: String(b.nomor_kk || '').trim(),
    blok: String(b.blok || '').trim(),
    alamat: String(b.alamat || '').trim(),
    status_hunian: HUNIAN.includes(b.status_hunian) ? b.status_hunian : 'Tetap',
    tanggal_masuk: String(b.tanggal_masuk || '').trim(),
    catatan: String(b.catatan || '').trim(),
  };
}

// POST /kk/tambah
exports.tambah = (req, res) => {
  const d = bacaBody(req.body);
  const rt_id = rtTujuan(req, req.body.rt_id);
  if (!d.nomor_kk || !d.blok) { flash(res, 'Nomor KK dan Blok wajib diisi.'); return res.redirect('/kk/tambah'); }
  if (rt_id == null) { flash(res, 'Pilih RT tujuan untuk KK ini.'); return res.redirect('/kk/tambah'); }
  if (db.prepare('SELECT id FROM kk WHERE nomor_kk = ?').get(d.nomor_kk)) {
    flash(res, 'Nomor KK ' + d.nomor_kk + ' sudah terdaftar.');
    return res.redirect('/kk/tambah');
  }
  db.prepare(`INSERT INTO kk (rt_id, nomor_kk, blok, alamat, status_hunian, tanggal_masuk, catatan)
              VALUES (@rt_id, @nomor_kk, @blok, @alamat, @status_hunian, @tanggal_masuk, @catatan)`).run({ ...d, rt_id });
  flash(res, 'KK ' + d.nomor_kk + ' berhasil ditambahkan.');
  res.redirect('/kk');
};

// POST /kk/edit/:id
exports.edit = (req, res) => {
  const { kk, err } = kkDalamScope(req, req.params.id);
  if (err === 'notfound') { flash(res, 'Data KK tidak ditemukan.'); return res.redirect('/kk'); }
  if (err === 'forbidden') return aksesDitolak(res);
  const d = bacaBody(req.body);
  if (!d.nomor_kk || !d.blok) { flash(res, 'Nomor KK dan Blok wajib diisi.'); return res.redirect('/kk/edit/' + kk.id); }
  const dup = db.prepare('SELECT id FROM kk WHERE nomor_kk = ? AND id != ?').get(d.nomor_kk, kk.id);
  if (dup) { flash(res, 'Nomor KK ' + d.nomor_kk + ' sudah dipakai KK lain.'); return res.redirect('/kk/edit/' + kk.id); }
  // Pengurus RT / RW admin berfilter: RT tidak berubah. RW admin gabungan boleh memindahkan RT.
  let rt_id = kk.rt_id;
  if (H.scopeRt(req) == null) {
    const dipilih = rtTujuan(req, req.body.rt_id);
    if (dipilih == null) { flash(res, 'Pilih RT tujuan untuk KK ini.'); return res.redirect('/kk/edit/' + kk.id); }
    rt_id = dipilih;
  }
  db.prepare(`UPDATE kk SET rt_id = @rt_id, nomor_kk = @nomor_kk, blok = @blok, alamat = @alamat,
              status_hunian = @status_hunian, tanggal_masuk = @tanggal_masuk, catatan = @catatan
              WHERE id = ?`).run({ ...d, rt_id }, kk.id);
  flash(res, 'KK ' + d.nomor_kk + ' berhasil diperbarui.');
  res.redirect('/kk');
};

// POST /kk/hapus/:id (cascade anggota via FK ON DELETE CASCADE)
exports.hapus = (req, res) => {
  const { kk, err } = kkDalamScope(req, req.params.id);
  if (err === 'notfound') { flash(res, 'Data KK tidak ditemukan.'); return res.redirect('/kk'); }
  if (err === 'forbidden') return aksesDitolak(res);
  db.prepare('DELETE FROM kk WHERE id = ?').run(kk.id);
  flash(res, 'KK ' + kk.nomor_kk + ' beserta anggotanya telah dihapus.');
  res.redirect('/kk');
};
