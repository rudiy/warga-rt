// Modul PBB — pemantauan SPPT per KK per tahun.
// Murni menambah: tidak menyentuh iuran_tagihan, iuran_setoran, maupun kas_transaksi,
// karena uang PBB disetor warga ke negara, bukan ke kas RT.
const multer = require('multer');
const XLSX = require('xlsx');
const db = require('../config/db');
const H = require('../utils/helpers');
const Read = require('../utils/importRead');
const pbbWa = require('../utils/pbbWa');

const STATUS = ['Belum', 'Lunas', 'Ditunda'];

// Bukti bayar / scan SPPT: gambar saja, maks 4 MB (sama seperti bukti iuran)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    cb(new Error('Bukti hanya boleh berupa gambar (JPG/PNG), maksimal 4 MB.'));
  },
});
exports.upload = upload;

// File impor daftar SPPT (CSV/Excel), maks 3 MB — sama seperti impor KK & warga
const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/\.(csv|xlsx|xls)$/i.test(file.originalname)) return cb(null, true);
    cb(new Error('File harus berformat .csv, .xlsx, atau .xls.'));
  },
});
exports.importUpload = importUpload;

function flash(res, msg) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
}

function parseIntSafe(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}

function denyRt(res, pesan) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: pesan || 'Data PBB ini bukan milik RT Anda.' });
}

// 'Rp 1.850.000' / '1,850,000' / 1850000 -> 1850000
function normNominal(v) {
  const digits = String(v == null ? '' : v).replace(/[^\d]/g, '');
  return Math.max(0, parseInt(digits, 10) || 0);
}

function normStatus(s) {
  const x = String(s || '').trim().toLowerCase();
  if (!x) return null;
  if (x.startsWith('lunas') || x.startsWith('bayar') || x.startsWith('sudah') || x === 'y' || x === '1' || x.startsWith('paid')) return 'Lunas';
  if (x.startsWith('tunda') || x.startsWith('hangus') || x.startsWith('sengketa')) return 'Ditunda';
  return 'Belum';
}

// NOP kadang terbaca Excel membawa spasi/titik — rapikan, selain itu dibiarkan apa adanya
function normNop(v) {
  return String(v == null ? '' : v).replace(/[\s.-]/g, '').trim();
}

function tahunAktif() {
  return new Date().getFullYear();
}

// Baris PBB + data KK, sekaligus cek scope RT pemohon
function pbbDalamScope(req, id) {
  const row = db.prepare(`
    SELECT p.*, k.blok, k.nomor_kk, k.rt_id AS kk_rt, rt.kode AS rt_kode
    FROM pbb p JOIN kk k ON k.id = p.kk_id LEFT JOIN rt ON rt.id = k.rt_id
    WHERE p.id = ?`).get(id);
  if (!row) return { err: 'notfound' };
  const rtId = H.scopeRt(req);
  if (rtId != null && Number(row.kk_rt) !== Number(rtId)) return { err: 'forbidden' };
  return { row };
}

function bacaBody(b) {
  return {
    nop: normNop(b.nop),
    wajib_pajak: String(b.wajib_pajak || b.nama || '').trim(),
    nominal: normNominal(b.nominal),
    status: STATUS.includes(b.status) ? b.status : 'Belum',
    tanggal_bayar: /^\d{4}-\d{2}-\d{2}$/.test(String(b.tanggal_bayar || '').trim()) ? String(b.tanggal_bayar).trim() : '',
    catatan: String(b.catatan || '').trim(),
  };
}

// ==================== DAFTAR / MATRIKS PENGURUS ====================

exports.index = (req, res) => {
  const u = req.session.user;
  if (u.role === 'warga') return exports.wargaHome(req, res);

  const tahun = parseIntSafe(req.query.tahun, tahunAktif());
  // 'Diajukan' bukan kolom status: it filter klaim warga yang menunggu diperiksa
  const status = ['Belum', 'Lunas', 'Ditunda'].includes(req.query.status) ? req.query.status
    : (req.query.status === 'Diajukan' ? 'Diajukan' : '');
  const q = String(req.query.q || '').trim();
  const rtId = H.scopeRt(req);

  let sql = `
    SELECT p.*, k.blok, k.nomor_kk, rt.kode AS rt_kode,
           (SELECT w.nama FROM warga w WHERE w.kk_id = p.kk_id AND w.status_keluarga = 'Kepala Keluarga' LIMIT 1) AS nama_kepala
    FROM pbb p
    JOIN kk k ON k.id = p.kk_id
    LEFT JOIN rt ON rt.id = k.rt_id
    WHERE p.tahun = ? AND (? IS NULL OR k.rt_id = ?)`;
  const args = [tahun, rtId, rtId];
  if (status) { sql += ' AND p.status = ?'; args.push(status); }
  if (q) {
    sql += ' AND (k.blok LIKE ? OR p.nop LIKE ? OR p.wajib_pajak LIKE ? OR k.nomor_kk LIKE ?)';
    const like = '%' + q + '%';
    args.push(like, like, like, like);
  }
  sql += ' ORDER BY k.blok, p.nop';

  const daftar = db.prepare(sql).all(...args);

  // Ringkasan tahun ini (tanpa filter status/teks supaya angka tidak membingungkan)
  const agg = db.prepare(`
    SELECT COUNT(*) AS jumlah, COALESCE(SUM(nominal), 0) AS total,
           COALESCE(SUM(CASE WHEN status = 'Lunas' THEN nominal ELSE 0 END), 0) AS lunas_rp,
           COALESCE(SUM(CASE WHEN status = 'Lunas' THEN 1 ELSE 0 END), 0) AS lunas,
           COALESCE(SUM(CASE WHEN konfirmasi = 'Diajukan' THEN 1 ELSE 0 END), 0) AS diajukan,
           COUNT(DISTINCT CASE WHEN status = 'Lunas' THEN kk_id END) AS kk_lunas,
           COUNT(DISTINCT kk_id) AS kk_total
    FROM pbb p WHERE p.tahun = ? AND (? IS NULL OR p.rt_id = ?)`).get(tahun, rtId, rtId);

  const tahunList = [];
  for (let y = tahunAktif() - 3; y <= tahunAktif() + 1; y++) tahunList.push(y);

  // Daftar KK untuk form "Tambah SPPT" (pengurus RW: disertai kode RT)
  const kks = db.prepare(`
    SELECT k.id, k.blok, k.nomor_kk, rt.kode AS rt_kode,
           (SELECT w.nama FROM warga w WHERE w.kk_id = k.id AND w.status_keluarga = 'Kepala Keluarga' LIMIT 1) AS nama
    FROM kk k LEFT JOIN rt ON rt.id = k.rt_id
    WHERE k.status_keluarga = 'Aktif' AND (? IS NULL OR k.rt_id = ?)
    ORDER BY k.blok, k.nomor_kk`).all(rtId, rtId);

  res.render('pbb/index', {
    title: 'Pemantauan PBB',
    daftar, tahun, tahunList, status, q, rtId, agg, kks,
    jumlahTargetPengingat: db.prepare(`
      SELECT COUNT(DISTINCT p.kk_id) AS c FROM pbb p JOIN kk k ON k.id = p.kk_id
      WHERE p.tahun = ? AND p.status = 'Belum' AND k.status_keluarga = 'Aktif' AND (? IS NULL OR k.rt_id = ?)`)
      .get(tahun, rtId, rtId).c,
  });
};

// ==================== CRUD DATA SPPT ====================

// KK tujuan dalam scope: cari dari nomor_kk (utama) atau id kk
function kkUntukInput(req, body) {
  const rtId = H.scopeRt(req);
  let kk = null;
  const id = parseIntSafe(body.kk_id, 0);
  const nomor = String(body.nomor_kk || '').replace(/\D/g, '');
  if (id) kk = db.prepare('SELECT * FROM kk WHERE id = ?').get(id);
  else if (nomor) kk = db.prepare('SELECT * FROM kk WHERE nomor_kk = ?').get(nomor);
  if (!kk) return { err: 'KK tidak ditemukan — pilih KK atau isi nomor KK yang benar.' };
  if (rtId != null && Number(kk.rt_id) !== Number(rtId)) return { err: 'forbidden' };
  return { kk };
}

exports.tambah = (req, res) => {
  const b = req.body;
  const tahun = parseIntSafe(b.tahun, tahunAktif());
  const { kk, err } = kkUntukInput(req, b);
  if (err === 'forbidden') return denyRt(res);
  if (err) { flash(res, err); return res.redirect('/pbb?tahun=' + tahun); }
  const d = bacaBody(b);
  try {
    db.prepare(`INSERT INTO pbb (kk_id, rt_id, tahun, nop, wajib_pajak, nominal, status, tanggal_bayar, catatan, bukti_url, sumber)
                VALUES (?,?,?,?,?,?,?,?,?,?, 'manual')`)
      .run(kk.id, kk.rt_id, tahun, d.nop, d.wajib_pajak, d.nominal, d.status, d.tanggal_bayar,
        d.catatan, req.file ? H.saveUpload(req.file) : '');
    flash(res, `Data PBB ${kk.blok} tahun ${tahun} ditambahkan (${H.formatRp(d.nominal)}).`);
  } catch (e) {
    flash(res, /UNIQUE/i.test(e.message)
      ? 'Data PBB untuk KK, tahun, dan NOP itu sudah ada.'
      : 'Gagal menyimpan: ' + e.message);
  }
  res.redirect('/pbb?tahun=' + tahun);
};

exports.edit = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = pbbDalamScope(req, id);
  if (found.err === 'notfound') { flash(res, 'Data PBB tidak ditemukan.'); return res.redirect('/pbb'); }
  if (found.err === 'forbidden') return denyRt(res);
  const lama = found.row;
  const tahun = parseIntSafe(req.body.tahun, lama.tahun);
  const d = bacaBody(req.body);
  // rt_id tidak dipindahkan antar RT (mengikuti KK-nya)
  db.prepare(`UPDATE pbb SET tahun=?, nop=?, wajib_pajak=?, nominal=?, status=?, tanggal_bayar=?, catatan=? WHERE id=?`)
    .run(tahun, d.nop, d.wajib_pajak, d.nominal, d.status, d.tanggal_bayar, d.catatan, id);
  if (req.file) db.prepare('UPDATE pbb SET bukti_url=? WHERE id=?').run(H.saveUpload(req.file), id);
  // Perubahan status oleh pengurus selalu sah, termasuk membatalkan klaim warga
  if (d.status === 'Lunas' && lama.konfirmasi !== 'Diterima') {
    db.prepare("UPDATE pbb SET konfirmasi='Diterima', verifikasi_oleh=?, verifikasi_at=datetime('now','localtime') WHERE id=?")
      .run(req.session.user.id, id);
  }
  flash(res, 'Data PBB ' + lama.blok + ' tahun ' + tahun + ' diperbarui.');
  res.redirect('/pbb?tahun=' + tahun);
};

exports.hapus = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = pbbDalamScope(req, id);
  if (found.err === 'notfound') { flash(res, 'Data PBB tidak ditemukan.'); return res.redirect('/pbb'); }
  if (found.err === 'forbidden') return denyRt(res);
  db.prepare('DELETE FROM pbb WHERE id = ?').run(id);
  flash(res, 'Data PBB ' + found.row.blok + ' tahun ' + found.row.tahun + ' dihapus.');
  res.redirect('/pbb?tahun=' + found.row.tahun);
};

// Tandai cepat lunas / kembali belum (tanpa membuka form)
exports.ubahStatus = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = pbbDalamScope(req, id);
  if (found.err === 'notfound') { flash(res, 'Data PBB tidak ditemukan.'); return res.redirect('/pbb'); }
  if (found.err === 'forbidden') return denyRt(res);
  const mau = STATUS.includes(req.body.status) ? req.body.status : 'Belum';
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.tanggal_bayar || '').trim())
    ? String(req.body.tanggal_bayar).trim() : (mau === 'Lunas' ? H.today() : '');
  db.prepare(`UPDATE pbb SET status=?, tanggal_bayar=?, verifikasi_oleh=?, verifikasi_at=datetime('now','localtime')
              ${mau === 'Lunas' ? ", konfirmasi='Diterima'" : ''} WHERE id=?`)
    .run(mau, tanggal, req.session.user.id, id);
  flash(res, 'Status PBB ' + found.row.blok + ' tahun ' + found.row.tahun + ' → ' + mau +
    (mau === 'Lunas' ? ' (' + H.formatRp(found.row.nominal) + ', tidak masuk kas RT)' : '.'));
  res.redirect('/pbb?tahun=' + found.row.tahun);
};

// ==================== VERIFIKASI KLAIM WARGA ====================
// Warga boleh menandai "sudah bayar" + unggah bukti. Bendahara/pengurus boleh
// memverifikasi, tetapi tidak wajib: status masih bisa diubah lewat form di atas.

exports.terimaKlaim = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = pbbDalamScope(req, id);
  if (found.err === 'notfound') { flash(res, 'Data PBB tidak ditemukan.'); return res.redirect('/pbb'); }
  if (found.err === 'forbidden') return denyRt(res);
  const p = found.row;
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.tanggal_bayar || '').trim())
    ? String(req.body.tanggal_bayar).trim() : H.today();
  db.prepare(`UPDATE pbb SET status='Lunas', tanggal_bayar=?, konfirmasi='Diterima',
              verifikasi_oleh=?, verifikasi_at=datetime('now','localtime') WHERE id=?`)
    .run(tanggal, req.session.user.id, id);
  flash(res, `PBB ${p.blok} tahun ${p.tahun} DINYATAKAN LUNAS (${H.formatRp(p.nominal)}). Tidak dicatat ke kas RT karena PBB disetor ke negara.`);
  res.redirect('/pbb?tahun=' + p.tahun);
};

exports.tolakKlaim = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = pbbDalamScope(req, id);
  if (found.err === 'notfound') { flash(res, 'Data PBB tidak ditemukan.'); return res.redirect('/pbb'); }
  if (found.err === 'forbidden') return denyRt(res);
  const alasan = String(req.body.alasan || '').trim() || 'bukti belum jelas';
  const p = found.row;
  db.prepare(`UPDATE pbb SET konfirmasi='Ditolak', konfirmasi_catatan=?, verifikasi_oleh=?, verifikasi_at=datetime('now','localtime') WHERE id=?`)
    .run('Ditolak: ' + alasan + (p.konfirmasi_catatan ? ' | ' + p.konfirmasi_catatan : ''), req.session.user.id, id);
  flash(res, 'Klaim PBB ' + p.blok + ' ditolak: ' + alasan + '. Status tetap ' + p.status + '.');
  res.redirect('/pbb?tahun=' + p.tahun);
};

// ==================== WARGA ====================

exports.wargaHome = (req, res) => {
  const u = req.session.user;
  const kk = db.prepare('SELECT * FROM kk WHERE id = ?').get(u.kk_id) || null;
  const daftar = db.prepare(`
    SELECT * FROM pbb WHERE kk_id = ? ORDER BY tahun DESC, nop`).all(u.kk_id);
  const tahunIni = tahunAktif();
  const belum = daftar.filter((p) => p.tahun === tahunIni && p.status !== 'Lunas');
  res.render('pbb/warga', {
    title: 'PBB Keluarga Saya',
    kk, daftar, tahunIni,
    totalBelum: belum.reduce((a, p) => a + p.nominal, 0),
  });
};

// POST /pbb/konfirmasi — warga menyatakan sudah bayar + unggah bukti
exports.konfirmasi = (req, res) => {
  const u = req.session.user;
  const id = parseIntSafe(req.body.id, 0);
  const p = db.prepare('SELECT * FROM pbb WHERE id = ? AND kk_id = ?').get(id, u.kk_id);
  if (!p) { flash(res, 'Data PBB keluarga Anda tidak ditemukan.'); return res.redirect('/pbb'); }
  if (p.status === 'Lunas') { flash(res, 'PBB ' + p.tahun + ' sudah tercatat lunas — tidak perlu diajukan lagi.'); return res.redirect('/pbb'); }
  if (p.konfirmasi === 'Diajukan') { flash(res, 'Pengajuan Anda masih menunggu pemeriksaan pengurus.'); return res.redirect('/pbb'); }
  if (!req.file) { flash(res, 'Lampirkan foto bukti setor / SPPT agar bisa diperiksa pengurus.'); return res.redirect('/pbb'); }
  db.prepare(`UPDATE pbb SET konfirmasi='Diajukan', konfirmasi_bukti=?, konfirmasi_catatan=?,
              konfirmasi_oleh=?, konfirmasi_at=datetime('now','localtime') WHERE id=?`)
    .run(H.saveUpload(req.file), String(req.body.catatan || '').trim(), u.id, id);
  flash(res, 'Terima kasih, pengajuan PBB ' + p.tahun + ' (' + H.formatRp(p.nominal) + ') dikirim ke pengurus untuk diperiksa.');
  res.redirect('/pbb');
};

exports.batalKonfirmasi = (req, res) => {
  const u = req.session.user;
  const id = parseIntSafe(req.body.id, 0);
  db.prepare(`UPDATE pbb SET konfirmasi='Tidak', konfirmasi_bukti='', konfirmasi_catatan='' WHERE id=? AND kk_id=? AND konfirmasi='Diajukan'`)
    .run(id, u.kk_id);
  flash(res, 'Pengajuan dibatalkan.');
  res.redirect('/pbb');
};

// ==================== IMPOR DAFTAR SPPT ====================

const IMPORT_HEADER = ['rt', 'nomor_kk', 'blok', 'nop', 'wajib_pajak', 'tahun', 'nominal', 'status', 'tanggal_bayar', 'catatan'];

const HEADER_MAP = {
  rt: 'rt', kode_rt: 'rt', kode: 'rt',
  nomor_kk: 'nomor_kk', no_kk: 'nomor_kk', nokk: 'nomor_kk',
  blok: 'blok', rumah: 'blok', alamat: 'blok', lokasi: 'blok',
  nop: 'nop', nomor_objek_pajak: 'nop', objek_pajak: 'nop', no_pajak: 'nop',
  wajib_pajak: 'wajib_pajak', nama: 'wajib_pajak', nama_wajib: 'wajib_pajak',wp: 'wajib_pajak',
  tahun: 'tahun', thn: 'tahun', tahun_pajak: 'tahun',
  nominal: 'nominal', jumlah: 'nominal', pbb: 'nominal', pbb_terutang: 'nominal', sppt: 'nominal',
  status: 'status', keterangan_status: 'status',
  tanggal_bayar: 'tanggal_bayar', tgl_bayar: 'tanggal_bayar', tanggal: 'tanggal_bayar',
  catatan: 'catatan', ket: 'catatan',
};

exports.formImport = (req, res) => {
  const rtList = db.prepare('SELECT id, kode FROM rt WHERE aktif = 1 ORDER BY kode').all();
  res.render('pbb/impor', { title: 'Impor Daftar SPPT PBB', rtList, scope: H.scopeRt(req), hasil: null, HEADER: IMPORT_HEADER });
};

// Template CSV (pemisah titik-koma + BOM, sama seperti export lain agar rapi di Excel Indonesia)
exports.importTemplate = (req, res) => {
  const y = tahunAktif();
  const rows = [IMPORT_HEADER,
    ['RT 05', '3213011203000001', 'A-01', '321301010100500001', 'Joko Susilo', y, '185.000', 'Belum', '', ''],
    ['RT 05', '3213011203000002', 'A-02', '321301010100500002', 'Sri Lestari', y, '212.500', 'Lunas', y + '-08-14', 'bayar di Bank BJB'],
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=template-impor-pbb.csv');
  res.send(H.toCsv(rows));
};

// Template XLSX dibuat saat diminta (tidak perlu file biner ikut di repo)
exports.importTemplateXlsx = (req, res) => {
  const y = tahunAktif();
  const aoa = [IMPORT_HEADER,
    ['RT 05', '3213011203000001', 'A-01', '321301010100500001', 'Joko Susilo', String(y), '185.000', 'Belum', '', ''],
    ['RT 05', '3213011203000002', 'A-02', '321301010100500002', 'Sri Lestari', String(y), '212.500', 'Lunas', y + '-08-14', 'bayar di Bank BJB'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 8 }, { wch: 18 }, { wch: 8 }, { wch: 20 }, { wch: 20 }, { wch: 8 }, { wch: 12 }, { wch: 9 }, { wch: 12 }, { wch: 22 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'SPPT');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename=template-impor-pbb.xlsx');
  res.send(buf);
};

exports.doImport = (req, res) => {
  const rtList = db.prepare('SELECT id, kode FROM rt WHERE aktif = 1 ORDER BY kode').all();
  const render = (hasil) => res.render('pbb/impor', { title: 'Impor Daftar SPPT PBB', rtList, scope: H.scopeRt(req), hasil, HEADER: IMPORT_HEADER });
  const scope = H.scopeRt(req);

  if (!req.file) { flash(res, 'Pilih file CSV/Excel terlebih dahulu.'); return res.redirect('/pbb/impor'); }
  let aoa;
  try { aoa = Read.bacaFile(req.file); }
  catch (e) { flash(res, 'Gagal membaca file: ' + e.message); return res.redirect('/pbb/impor'); }

  const { rows, fields } = Read.aoaToRows(aoa, HEADER_MAP);
  if (!rows.length) { flash(res, 'Tidak ada baris data terbaca — periksa header file.'); return res.redirect('/pbb/impor'); }
  const missing = ['nop', 'nominal'].filter((n) => !fields.includes(n));
  // KK wajib bisa dikenali: harus ada nomor_kk atau blok
  if (!fields.includes('nomor_kk') && !fields.includes('blok')) missing.push('nomor_kk / blok');
  if (missing.length) { flash(res, 'Kolom wajib belum ada: ' + missing.join(', ') + '. Unduh template untuk format yang benar.'); return res.redirect('/pbb/impor'); }

  // Peta pengenalan KK: nomor KK (utama), lalu blok per RT (blok "A-01" bisa
  // dipakai RT berbeda, jadi tidak boleh dicocokkan tanpa memperhatikan RT).
  const kks = db.prepare('SELECT id, rt_id, blok, nomor_kk FROM kk WHERE status_keluarga = \'Aktif\'').all();
  const byNomor = new Map();
  const byRtBlok = new Map();
  const byBlok = new Map();
  for (const k of kks) {
    byNomor.set(String(k.nomor_kk || '').replace(/\D/g, ''), k);
    const b = String(k.blok || '').trim().toLowerCase();
    if (!b) continue;
    const rk = k.rt_id + '|' + b;
    byRtBlok.set(rk, byRtBlok.has(rk) ? null : k);
    byBlok.set(b, byBlok.has(b) ? null : k);
  }

  const errors = [];
  let dibuat = 0, diperbarui = 0, dilewati = 0;
  const filePunyaStatus = fields.includes('status');

  const doTx = db.transaction(() => {
    rows.forEach((raw, i) => {
      const baris = i + 1;
      const nop = normNop(raw.nop);
      const nomor = String(raw.nomor_kk || '').replace(/\D/g, '');
      const blok = String(raw.blok || '').trim();
      const nama = String(raw.wajib_pajak || '').trim();

      let kk = nomor ? byNomor.get(nomor) : null;
      if (!kk && blok) {
        const rtDikirim = scope != null ? scope : (Read.findRt(raw.rt, rtList) || {}).id;
        const kunci = rtDikirim == null ? blok.toLowerCase() : rtDikirim + '|' + blok.toLowerCase();
        const hit = rtDikirim == null ? byBlok.get(kunci) : byRtBlok.get(kunci);
        if (hit === null) {
          errors.push({ baris, nama: nama || blok, alasan: `Blok ${blok} dipakai lebih dari satu KK — isi kolom nomor_kk` });
          return;
        }
        kk = hit;
      }
      if (!kk) { errors.push({ baris, nama: nama || '-', alasan: 'KK tidak ditemukan (cek nomor_kk / blok)' }); return; }
      if (scope != null && Number(kk.rt_id) !== Number(scope)) { errors.push({ baris, nama: nama || kk.blok, alasan: 'KK berada di luar RT Anda' }); return; }
      if (!nop) { errors.push({ baris, nama: nama || kk.blok, alasan: 'NOP kosong' }); return; }

      const tahun = parseIntSafe(String(raw.tahun || '').replace(/\D/g, ''), tahunAktif());
      if (tahun < 1990 || tahun > 2200) { errors.push({ baris, nama: nama || kk.blok, alasan: 'Tahun pajak tidak valid: ' + raw.tahun }); return; }
      const nominal = normNominal(raw.nominal);
      if (!nominal) { errors.push({ baris, nama: nama || kk.blok, alasan: 'Nominal kosong / tidak terbaca' }); return; }
      const st = normStatus(raw.status) || 'Belum';
      const tanggal = st === 'Lunas' ? (Read.normTanggal(raw.tanggal_bayar) || H.today()) : '';
      const catatan = String(raw.catatan || '').trim();

      const lama = db.prepare('SELECT * FROM pbb WHERE kk_id = ? AND tahun = ? AND nop = ?').get(kk.id, tahun, nop);
      if (!lama) {
        db.prepare(`INSERT INTO pbb (kk_id, rt_id, tahun, nop, wajib_pajak, nominal, status, tanggal_bayar, catatan, sumber)
                    VALUES (?,?,?,?,?,?,?,?,?, 'impor')`)
          .run(kk.id, kk.rt_id, tahun, nop, nama, nominal, st, tanggal, catatan);
        dibuat++;
      } else {
        // Data SPPT diperbarui; status hanya ikut file bila kolom status memang ada,
        // dan lunas lama tidak dibatalkan diam-diam oleh baris 'Belum'.
        const statusBaru = filePunyaStatus ? (lama.status === 'Lunas' && st !== 'Lunas' ? lama.status : st) : lama.status;
        db.prepare('UPDATE pbb SET rt_id=?, wajib_pajak=?, nominal=?, status=?, tanggal_bayar=?, catatan=?, sumber=\'impor\' WHERE id=?')
          .run(kk.rt_id, nama || lama.wajib_pajak, nominal, statusBaru,
            statusBaru === 'Lunas' ? (lama.tanggal_bayar || tanggal) : '', catatan || lama.catatan, lama.id);
        if (lama.nominal === nominal && lama.wajib_pajak === (nama || lama.wajib_pajak) && lama.status === statusBaru) dilewati++;
        else diperbarui++;
      }
    });
    return { dibuat, diperbarui, dilewati, errors, totalBaris: rows.length };
  });

  render(doTx());
};

// ==================== EXPORT & PENGINGAT ====================

exports.exportCsv = (req, res) => {
  const tahun = parseIntSafe(req.params.tahun, tahunAktif());
  const rtId = H.scopeRt(req);
  const rows = db.prepare(`
    SELECT k.blok, rt.kode AS rt_kode, k.nomor_kk, p.nop, p.wajib_pajak, p.nominal, p.status, p.tanggal_bayar, p.catatan
    FROM pbb p JOIN kk k ON k.id = p.kk_id LEFT JOIN rt ON rt.id = k.rt_id
    WHERE p.tahun = ? AND (? IS NULL OR k.rt_id = ?)
    ORDER BY k.blok, p.nop`).all(tahun, rtId, rtId);
  const out = [['blok', 'rt', 'nomor_kk', 'nop', 'wajib_pajak', 'nominal', 'status', 'tanggal_bayar', 'catatan']]
    .concat(rows.map((r) => [r.blok, r.rt_kode || '', r.nomor_kk, r.nop, r.wajib_pajak, r.nominal, r.status, r.tanggal_bayar, r.catatan]));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename=pbb-${tahun}.csv`);
  res.send(H.toCsv(out));
};

exports.pengingat = (req, res) => {
  const tahun = parseIntSafe(req.body.tahun, tahunAktif());
  const rtId = H.scopeRt(req);
  return pbbWa.kirimPengingat(rtId, tahun, { force: !!req.body.force })
    .then((r) => {
      if (r.skipped) flash(res, r.reason);
      else flash(res, `Pengingat PBB ${tahun}: ${r.sent} KK terkirim, ${r.skip} dilewati (sudah dikirim / belum ada nomor WA), ${r.fail} gagal.`);
      res.redirect('/pbb?tahun=' + tahun);
    })
    .catch((e) => { flash(res, 'Pengingat gagal dikirim: ' + e.message); res.redirect('/pbb?tahun=' + tahun); });
};
