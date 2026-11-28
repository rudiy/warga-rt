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

// Ambil KK sekaligus cek scope RT: { kk } atau { err: 'notfound'|'forbidden' }
function kkDalamScope(req, id) {
  const kk = db.prepare('SELECT * FROM kk WHERE id = ?').get(id);
  if (!kk) return { err: 'notfound' };
  const rtId = H.scopeRt(req);
  if (rtId != null && Number(kk.rt_id) !== Number(rtId)) return { err: 'forbidden' };
  return { kk };
}

// RT tujuan untuk KK baru: pengurus RT -> RT sendiri; RW admin tanpa filter -> pilihan form
function rtTujuan(req, posted) {
  const rtId = H.scopeRt(req);
  if (rtId != null) return rtId; // abaikan rt_id kiriman pengurus RT
  const p = parseInt(posted, 10);
  if (!p) return null;
  const rt = db.prepare('SELECT id FROM rt WHERE id = ? AND aktif = 1').get(p);
  return rt ? rt.id : null;
}

// Buat nomor KK sementara bila form warga datang tidak mengisi nomor_kk
function nomorKkOtomatis() {
  let n;
  do {
    n = 'B' + String(Date.now()).slice(-11) + String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  } while (db.prepare('SELECT id FROM kk WHERE nomor_kk = ?').get(n));
  return n;
}

// GET /mutasi : form + daftar riwayat mutasi
exports.index = (req, res) => {
  const bind = [H.scopeRt(req), H.scopeRt(req)];

  const riwayat = db.prepare(`
    SELECT k.*, r.kode AS rt_kode,
      (SELECT COUNT(*) FROM warga w WHERE w.kk_id = k.id) AS jumlah,
      (SELECT w.nama FROM warga w WHERE w.kk_id = k.id AND w.status_keluarga = 'Kepala Keluarga' LIMIT 1) AS nama_kapala
    FROM kk k
    LEFT JOIN rt r ON r.id = k.rt_id
    WHERE (k.status_keluarga != 'Aktif' OR (k.tanggal_keluar IS NOT NULL AND k.tanggal_keluar != ''))
      AND (? IS NULL OR k.rt_id = ?)
    ORDER BY COALESCE(k.tanggal_keluar, k.created_at) DESC`).all(...bind);

  // KK aktif untuk dipilih pada form pindah/meninggal
  const kkAktif = db.prepare(`
    SELECT k.id, k.nomor_kk, k.blok, r.kode AS rt_kode,
      (SELECT w.nama FROM warga w WHERE w.kk_id = k.id AND w.status_keluarga = 'Kepala Keluarga' LIMIT 1) AS nama_kapala
    FROM kk k
    LEFT JOIN rt r ON r.id = k.rt_id
    WHERE k.status_keluarga = 'Aktif' AND (? IS NULL OR k.rt_id = ?)
    ORDER BY k.blok, k.nomor_kk`).all(...bind);

  res.render('mutasi/index', { title: 'Mutasi Warga', riwayat, kkAktif, HUNIAN, today: H.today() });
};

// POST /mutasi/pindah  &  POST /mutasi/meninggal
function keluar(req, res, statusBaru) {
  const { kk, err } = kkDalamScope(req, req.body.kk_id);
  if (err === 'notfound') { flash(res, 'Pilih KK terlebih dahulu.'); return res.redirect('/mutasi'); }
  if (err === 'forbidden') return aksesDitolak(res);
  const tanggal_keluar = String(req.body.tanggal_keluar || '').trim() || H.today();
  const catatan = String(req.body.catatan || '').trim();
  db.prepare("UPDATE kk SET status_keluarga = ?, tanggal_keluar = ?, catatan = ? WHERE id = ?")
    .run(statusBaru, tanggal_keluar, catatan || kk.catatan, kk.id);
  flash(res, 'KK ' + kk.nomor_kk + ' (' + kk.blok + ') ditandai ' + statusBaru + '.');
  res.redirect('/mutasi');
}

exports.pindah = (req, res) => keluar(req, res, 'Pindah');
exports.meninggal = (req, res) => keluar(req, res, 'Meninggal');

// POST /mutasi/aktifkan : kembalikan KK ke Aktif
exports.aktifkan = (req, res) => {
  const { kk, err } = kkDalamScope(req, req.body.kk_id);
  if (err === 'notfound') { flash(res, 'Data KK tidak ditemukan.'); return res.redirect('/mutasi'); }
  if (err === 'forbidden') return aksesDitolak(res);
  db.prepare("UPDATE kk SET status_keluarga = 'Aktif', tanggal_keluar = NULL WHERE id = ?").run(kk.id);
  flash(res, 'KK ' + kk.nomor_kk + ' (' + kk.blok + ') telah diaktifkan kembali.');
  res.redirect('/mutasi');
};

// POST /mutasi/datang : buat KK baru + anggota pertama sekaligus
exports.datang = (req, res) => {
  const nama = String(req.body.nama || '').trim();
  const nik = String(req.body.nik || '').trim();
  const blok = String(req.body.blok || '').trim();
  const jenis = req.body.jenis_kelamin === 'P' ? 'P' : 'L';
  const status_hunian = HUNIAN.includes(req.body.status_hunian) ? req.body.status_hunian : 'Tetap';
  const no_kk_asal = String(req.body.no_kk_asal || '').trim();
  const tanggal_masuk = String(req.body.tanggal_masuk || '').trim() || H.today();
  const nomor_kk_baru = String(req.body.nomor_kk || '').trim();
  const rt_id = rtTujuan(req, req.body.rt_id);

  const back = '/mutasi#datang';
  if (!nama || !blok) { flash(res, 'Nama dan Blok wajib diisi.'); return res.redirect(back); }
  if (rt_id == null) { flash(res, 'Pilih RT tujuan untuk warga datang.'); return res.redirect(back); }
  if (!/^\d{16}$/.test(nik)) { flash(res, 'NIK harus tepat 16 digit angka.'); return res.redirect(back); }
  if (db.prepare('SELECT id FROM warga WHERE nik = ?').get(nik)) { flash(res, 'NIK ' + nik + ' sudah terdaftar.'); return res.redirect(back); }
  if (nomor_kk_baru && db.prepare('SELECT id FROM kk WHERE nomor_kk = ?').get(nomor_kk_baru)) {
    flash(res, 'Nomor KK ' + nomor_kk_baru + ' sudah dipakai.');
    return res.redirect(back);
  }

  const nomorKk = nomor_kk_baru || nomorKkOtomatis();
  const run = db.transaction(() => {
    const r = db.prepare(`INSERT INTO kk (rt_id, nomor_kk, blok, status_hunian, tanggal_masuk, status_keluarga)
        VALUES (?, ?, ?, ?, ?, 'Aktif')`).run(rt_id, nomorKk, blok, status_hunian, tanggal_masuk);
    const kk_id = r.lastInsertRowid;
    db.prepare(`INSERT INTO warga (kk_id, nik, nama, jenis_kelamin, status_keluarga, status_kependudukan, no_kk_asal, tanggal_pindah)
        VALUES (?, ?, ?, ?, 'Kepala Keluarga', ?, ?, ?)`)
      .run(kk_id, nik, nama, jenis, status_hunian, no_kk_asal, tanggal_masuk);
    return kk_id;
  });
  const kk_id = run();
  flash(res, 'Warga datang ' + nama + ' berhasil dicatat (KK ' + nomorKk + ').');
  res.redirect('/warga/detail/' + kk_id);
};
