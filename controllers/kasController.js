const multer = require('multer');
const db = require('../config/db');
const H = require('../utils/helpers');

// Upload nota/struk: memoryStorage, field 'bukti', max 4MB, gambar saja
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    cb(new Error('Foto nota hanya boleh berupa gambar (JPG/PNG), maksimal 4 MB.'));
  }
});

exports.upload = upload;

function flash(res, msg) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
}

function parseIntSafe(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}

function buildFilter(q, rtId) {
  const tahun = parseIntSafe(q.tahun, new Date().getFullYear());
  const bulan = parseIntSafe(q.bulan, 0); // 0 = semua bulan
  const tipe = ['masuk', 'keluar'].includes(q.tipe) ? q.tipe : '';
  const where = ["strftime('%Y', kt.tanggal) = ?"];
  const params = [String(tahun)];
  if (bulan >= 1 && bulan <= 12) {
    where.push("strftime('%m', kt.tanggal) = ?");
    params.push(String(bulan).padStart(2, '0'));
  }
  if (tipe) where.push('kt.tipe = ?'), params.push(tipe);
  // Kas bersifat per RT; rtId NULL (pengurus RW tanpa filter) = gabungan semua RT
  where.push('(? IS NULL OR kt.rt_id = ?)');
  params.push(rtId, rtId);
  return { tahun, bulan, tipe, where: where.join(' AND '), params };
}

function saldoTotal(rtId) {
  const rb = [rtId, rtId];
  const m = db.prepare("SELECT COALESCE(SUM(jumlah),0) s FROM kas_transaksi WHERE tipe='masuk' AND (? IS NULL OR rt_id = ?)").get(...rb).s;
  const k = db.prepare("SELECT COALESCE(SUM(jumlah),0) s FROM kas_transaksi WHERE tipe='keluar' AND (? IS NULL OR rt_id = ?)").get(...rb).s;
  return { masuk: m, keluar: k, saldo: m - k };
}

const KAS_SELECT = `
  SELECT kt.*, rt.kode AS rt_kode FROM kas_transaksi kt
  LEFT JOIN rt ON rt.id = kt.rt_id`;

// Transaksi kas hanya boleh disentuh pengurus RT pemilik transaksi tsb
function findKasInScope(req, id) {
  const t = db.prepare('SELECT * FROM kas_transaksi WHERE id = ?').get(id);
  if (!t) return { err: 'Transaksi tidak ditemukan.' };
  const rtId = H.scopeRt(req);
  if (rtId != null && t.rt_id !== rtId) return { deny: true };
  return { tx: t };
}

function denyRt(res) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: 'Transaksi kas ini bukan milik RT Anda.' });
}

// RT tujuan pencatatan: pengurus RT otomatis, pengurus RW wajib memilih
function targetRt(req, res) {
  const scope = H.scopeRt(req);
  if (scope) return scope;
  const picked = db.prepare('SELECT id FROM rt WHERE id = ? AND aktif = 1')
    .get(parseIntSafe(req.body.rt_id, 0));
  if (!picked) {
    flash(res, 'Pilih dulu RT tujuan transaksi kas (menu Semua RT hanya untuk melihat gabungan).');
    return null;
  }
  return picked.id;
}

// ================= BOOK KAS UMUM =================

exports.index = (req, res) => {
  const rtId = H.scopeRt(req);
  const f = buildFilter(req.query, rtId);
  const rows = db.prepare(`${KAS_SELECT} WHERE ${f.where} ORDER BY kt.tanggal DESC, kt.id DESC`).all(...f.params);
  const totalMasuk = rows.filter((r) => r.tipe === 'masuk').reduce((a, r) => a + r.jumlah, 0);
  const totalKeluar = rows.filter((r) => r.tipe === 'keluar').reduce((a, r) => a + r.jumlah, 0);
  const saldo = saldoTotal(rtId);
  const tahunList = [];
  const cur = new Date().getFullYear();
  for (let y = cur - 3; y <= cur + 1; y++) tahunList.push(y);
  res.render('kas/index', {
    title: 'Buku Kas Umum',
    rows, f, totalMasuk, totalKeluar, saldo, tahunList, rtId,
    today: H.today(), BULAN_ID: H.BULAN_ID
  });
};

function readKasBody(body) {
  const tipe = body.tipe === 'keluar' ? 'keluar' : 'masuk';
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(body.tanggal || '') ? body.tanggal : H.today();
  const kategori = String(body.kategori || '').trim() || (tipe === 'masuk' ? 'Pemasukan Lain' : 'Pengeluaran Lain');
  const keterangan = String(body.keterangan || '').trim();
  const jumlah = Math.max(0, Math.round(Number(body.jumlah) || 0));
  return { tipe, tanggal, kategori, keterangan, jumlah };
}

exports.tambah = (req, res) => {
  const u = req.session.user;
  const d = readKasBody(req.body);
  if (!d.keterangan) { flash(res, 'Keterangan transaksi wajib diisi.'); return res.redirect('/kas'); }
  if (d.jumlah <= 0) { flash(res, 'Jumlah harus lebih dari 0.'); return res.redirect('/kas'); }
  const rtId = targetRt(req, res);
  if (rtId == null) return res.redirect('/kas');
  const buktiUrl = req.file ? H.saveUpload(req.file) : '';
  db.prepare('INSERT INTO kas_transaksi (rt_id, tipe, tanggal, kategori, keterangan, jumlah, bukti_url, user_id) VALUES (?,?,?,?,?,?,?,?)')
    .run(rtId, d.tipe, d.tanggal, d.kategori, d.keterangan, d.jumlah, buktiUrl, u.id);
  const kode = (db.prepare('SELECT kode FROM rt WHERE id = ?').get(rtId) || {}).kode || '';
  flash(res, `Transaksi ${d.tipe} ${H.formatRp(d.jumlah)} (${kode}) dicatat di buku kas.`);
  res.redirect('/kas');
};

exports.edit = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = findKasInScope(req, id);
  if (found.deny) return denyRt(res);
  if (found.err) { flash(res, found.err); return res.redirect('/kas'); }
  const t = found.tx;
  const d = readKasBody({ ...req.body, tanggal: req.body.tanggal || t.tanggal });
  if (!d.keterangan) { flash(res, 'Keterangan transaksi wajib diisi.'); return res.redirect('/kas'); }
  // Bukti baru opsional; tanpa upload -> pertahankan bukti lama. rt_id tidak dipindah antar RT.
  const buktiUrl = req.file ? H.saveUpload(req.file) : t.bukti_url;
  db.prepare('UPDATE kas_transaksi SET tipe=?, tanggal=?, kategori=?, keterangan=?, jumlah=?, bukti_url=? WHERE id=?')
    .run(d.tipe, d.tanggal, d.kategori, d.keterangan, d.jumlah, buktiUrl, id);
  flash(res, 'Transaksi diperbarui.');
  res.redirect('/kas');
};

exports.hapus = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = findKasInScope(req, id);
  if (found.deny) return denyRt(res);
  if (found.tx) db.prepare('DELETE FROM kas_transaksi WHERE id = ?').run(id);
  flash(res, found.tx ? 'Transaksi dihapus.' : found.err);
  res.redirect('/kas');
};

// ================= LAPORAN KEUANGAN =================

function buildLaporan(tahun, rtId) {
  const rb = [rtId, rtId];
  const rows = db.prepare(`
    SELECT strftime('%m', tanggal) AS m,
           SUM(CASE WHEN tipe='masuk' THEN jumlah ELSE 0 END) AS masuk,
           SUM(CASE WHEN tipe='keluar' THEN jumlah ELSE 0 END) AS keluar
    FROM kas_transaksi WHERE strftime('%Y', tanggal) = ? AND (? IS NULL OR rt_id = ?) GROUP BY m`)
    .all(String(tahun), ...rb);

  const monthly = [];
  let saldoAkumulasi = 0;
  // saldo awal = seluruh transaksi sebelum tahun tsb
  const awal = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN tipe='masuk' THEN jumlah ELSE -jumlah END),0) AS s
    FROM kas_transaksi WHERE strftime('%Y', tanggal) < ? AND (? IS NULL OR rt_id = ?)`)
    .get(String(tahun), ...rb).s;
  saldoAkumulasi = awal;
  for (let b = 1; b <= 12; b++) {
    const mm = String(b).padStart(2, '0');
    const r = rows.find((x) => x.m === mm);
    const masuk = r ? r.masuk : 0;
    const keluar = r ? r.keluar : 0;
    saldoAkumulasi += masuk - keluar;
    monthly.push({ bulan: b, nama: H.BULAN_SINGKAT[b - 1], masuk, keluar, saldo: saldoAkumulasi });
  }
  const totalMasuk = monthly.reduce((a, m) => a + m.masuk, 0);
  const totalKeluar = monthly.reduce((a, m) => a + m.keluar, 0);
  return { tahun, awal, monthly, totalMasuk, totalKeluar, akhir: awal + totalMasuk - totalKeluar };
}

// Rincian per RT — dipakai pengurus RW saat melihat gabungan "Semua RT"
function buildPerRt(tahun) {
  return db.prepare(`
    SELECT kt.rt_id, rt.kode AS rt_kode,
      SUM(CASE WHEN strftime('%Y', kt.tanggal) = ? AND kt.tipe='masuk' THEN kt.jumlah ELSE 0 END) AS masuk,
      SUM(CASE WHEN strftime('%Y', kt.tanggal) = ? AND kt.tipe='keluar' THEN kt.jumlah ELSE 0 END) AS keluar,
      SUM(CASE WHEN kt.tipe='masuk' THEN kt.jumlah ELSE -kt.jumlah END) AS saldo
    FROM kas_transaksi kt LEFT JOIN rt ON rt.id = kt.rt_id
    GROUP BY kt.rt_id, rt.kode ORDER BY rt.kode IS NULL, rt.kode`).all(String(tahun), String(tahun));
}

exports.laporan = (req, res) => {
  const tahun = parseIntSafe(req.query.tahun, new Date().getFullYear());
  const rtId = H.scopeRt(req);
  const lap = buildLaporan(tahun, rtId);
  const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  const tahunList = [];
  const cur = new Date().getFullYear();
  for (let y = cur - 3; y <= cur + 1; y++) tahunList.push(y);
  const chart = {
    labels: lap.monthly.map((m) => m.nama),
    masuk: lap.monthly.map((m) => m.masuk),
    keluar: lap.monthly.map((m) => m.keluar),
    saldo: lap.monthly.map((m) => m.saldo)
  };
  const perRt = rtId == null ? buildPerRt(tahun) : [];
  res.render('kas/laporan', { title: 'Laporan Keuangan', lap, settings, chartJson: JSON.stringify(chart), tahun, tahunList, rtId, perRt });
};

exports.cetak = (req, res) => {
  const tahun = parseIntSafe(req.query.tahun, new Date().getFullYear());
  const bulan = parseIntSafe(req.query.bulan, 0);
  const rtId = H.scopeRt(req);
  const lap = buildLaporan(tahun, rtId);
  const f = buildFilter({ tahun, bulan: bulan || '' }, rtId);
  const rows = db.prepare(`${KAS_SELECT} WHERE ${f.where} ORDER BY kt.tanggal, kt.id`).all(...f.params);
  // saldo berjalan: mulai dari saldo sebelum tahun (atau sebelum bulan jika difilter bulan)
  let running;
  if (bulan >= 1 && bulan <= 12) {
    running = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN tipe='masuk' THEN jumlah ELSE -jumlah END),0) s FROM kas_transaksi
      WHERE tanggal < ? AND (? IS NULL OR rt_id = ?)`)
      .get(`${tahun}-${String(bulan).padStart(2, '0')}-01`, rtId, rtId).s;
  } else {
    running = lap.awal;
  }
  const list = rows.map((r) => { running += r.tipe === 'masuk' ? r.jumlah : -r.jumlah; return { ...r, saldo: running }; });
  const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get();
  res.render('kas/cetak', { title: 'Cetak Buku Kas', lap, rows: list, runningSaldo: running, tahun, bulan, settings, rtId, BULAN_ID: H.BULAN_ID });
};

exports.laporanCsv = (req, res) => {
  const tahun = parseIntSafe(req.query.tahun, new Date().getFullYear());
  const rtId = H.scopeRt(req);
  const lap = buildLaporan(tahun, rtId);
  const scopeKode = rtId ? ((db.prepare('SELECT kode FROM rt WHERE id = ?').get(rtId) || {}).kode || '') : '';
  const rwKode = (db.prepare('SELECT nama_rw FROM settings WHERE id = 1').get() || {}).nama_rw || 'RW';
  const judul = rtId
    ? `LAPORAN KEUANGAN ${scopeKode} — ${tahun}`
    : `LAPORAN KEUANGAN ${rwKode} — GABUNGAN SEMUA RT — ${tahun}`;
  const data = [[judul], []];
  data.push(['Bulan', 'Pemasukan', 'Pengeluaran', 'Saldo Akhir Bulan']);
  for (const m of lap.monthly) data.push([m.nama, m.masuk, m.keluar, m.saldo]);
  data.push([]);
  data.push(['Saldo Awal Tahun', lap.awal, '', '']);
  data.push(['Total Pemasukan', lap.totalMasuk, '', '']);
  data.push(['Total Pengeluaran', lap.totalKeluar, '', '']);
  data.push(['Saldo Akhir Tahun', lap.akhir, '', '']);
  if (rtId == null) {
    data.push([]);
    data.push(['RINCIAN PER RT', `Pemasukan ${tahun}`, `Pengeluaran ${tahun}`, 'Total Saldo Kas']);
    for (const r of buildPerRt(tahun)) {
      data.push([r.rt_kode || '(Tanpa RT)', r.masuk, r.keluar, r.saldo]);
    }
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename=laporan-keuangan-${tahun}.csv`);
  res.send(H.toCsv(data));
};
