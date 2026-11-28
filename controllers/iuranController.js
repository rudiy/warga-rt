const multer = require('multer');
const db = require('../config/db');
const H = require('../utils/helpers');
const wa = require('../utils/wa');

// Upload bukti transfer: memoryStorage, field 'bukti', max 4MB, gambar saja
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    cb(new Error('Bukti hanya boleh berupa gambar (JPG/PNG), maksimal 4 MB.'));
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

// Tombol penolakan untuk data di luar scope RT pemohon (pengurus RT lain)
function denyRt(res, pesan) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: pesan || 'Data ini bukan milik RT Anda.' });
}

// Nomor kuitansi urut per RT per tahun: KT-007/RT05/XI/2026
function nomorKuitansi(rtId, tanggal) {
  const d = tanggal ? new Date(String(tanggal).replace(' ', 'T')) : new Date();
  const tahun = d.getFullYear();
  const cnt = db.prepare(`
    SELECT COUNT(*) AS c FROM iuran_setoran s JOIN kk k ON k.id = s.kk_id
    WHERE k.rt_id = ? AND s.status = 'Diterima' AND s.nomor_kuitansi != ''
      AND substr(s.verified_at, 1, 4) = ?`).get(rtId, String(tahun)).c;
  const kode = (db.prepare('SELECT kode FROM rt WHERE id = ?').get(rtId) || {}).kode || '';
  return 'KT-' + H.nomorSurat(cnt + 1, tanggal, kode);
}

// Basis URL utk tautan kuitansi di pesan WA
function baseUrl(req) {
  return process.env.APP_URL || (req.protocol + '://' + req.get('host'));
}

// RT target untuk pembuatan data baru: pengurus RT otomatis, pengurus RW wajib memilih
function targetRt(req, res, redirect) {  const scope = H.scopeRt(req);
  if (scope) return scope;
  const picked = db.prepare('SELECT id FROM rt WHERE id = ? AND aktif = 1')
    .get(parseIntSafe(req.body.rt_id, 0));
  if (!picked) {
    flash(res, 'Pilih dulu RT untuk data ini (menu Semua RT hanya untuk melihat gabungan).');
    if (redirect) res.redirect(redirect);
    return null;
  }
  return picked.id;
}

// ================= MATRIKS TAGIHAN (pengurus) =================

function buildMatrix(tahun, rtId) {
  const now = new Date();
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;
  const rb = [rtId, rtId];

  const kks = db.prepare(`
    SELECT k.id, k.blok, k.nomor_kk, k.rt_id, rt.kode AS rt_kode,
           COALESCE(w.nama, '(tanpa nama)') AS nama
    FROM kk k
    LEFT JOIN warga w ON w.kk_id = k.id AND w.status_keluarga = 'Kepala Keluarga'
    LEFT JOIN rt ON rt.id = k.rt_id
    WHERE k.status_keluarga = 'Aktif' AND (? IS NULL OR k.rt_id = ?)
    ORDER BY k.blok, k.nomor_kk`).all(...rb);

  const tags = db.prepare(`
    SELECT t.*, it.nama AS jenis FROM iuran_tagihan t
    JOIN iuran_type it ON it.id = t.iuran_type_id
    JOIN kk k ON k.id = t.kk_id
    WHERE t.tahun = ? AND (? IS NULL OR k.rt_id = ?)`).all(tahun, ...rb);

  const sets = db.prepare(`
    SELECT s.*, it.nama AS jenis FROM iuran_setoran s
    JOIN iuran_type it ON it.id = s.iuran_type_id
    JOIN kk k ON k.id = s.kk_id
    WHERE s.tahun = ? AND (? IS NULL OR k.rt_id = ?)`).all(tahun, ...rb);

  let tertagih = 0, terkumpul = 0;
  const rows = kks.map((kk) => {
    const cells = [];
    for (let b = 1; b <= 12; b++) {
      const myTags = tags.filter((t) => t.kk_id === kk.id && t.bulan === b);
      const mySets = sets.filter((s) => s.kk_id === kk.id && s.bulan === b);
      let st = '';
      if (myTags.length) {
        const allLunas = myTags.every((t) => t.status === 'Lunas');
        if (allLunas) st = 'Lunas';
        else {
          const isPast = tahun < curYear || (tahun === curYear && b < curMonth);
          st = isPast ? 'Tunggak' : 'Belum';
        }
        tertagih += myTags.reduce((a, t) => a + t.jumlah, 0);
        terkumpul += myTags.filter((t) => t.status === 'Lunas').reduce((a, t) => a + t.jumlah, 0);
      }
      cells.push({ st, tags: myTags, set: mySets });
    }
    return { kk, cells };
  });

  return { tahun, rows, summary: { tertagih, terkumpul, belum: tertagih - terkumpul } };
}

exports.index = (req, res) => {
  const u = req.session.user;
  const tahun = parseIntSafe(req.query.tahun, new Date().getFullYear());

  if (u.role === 'warga') return exports.wargaHome(req, res, tahun);

  // Scope RT: pengurus RT = RT sendiri; pengurus RW = filter terpilih / gabungan semua RT
  const rtId = H.scopeRt(req);
  const matrix = buildMatrix(tahun, rtId);
  const tahunList = [];
  const cur = new Date().getFullYear();
  for (let y = cur - 3; y <= cur + 1; y++) tahunList.push(y);
  const types = db.prepare(`
    SELECT * FROM iuran_type WHERE aktif = 1 AND jenis = 'rutin' AND (? IS NULL OR rt_id = ?)
    ORDER BY nama`).all(rtId, rtId);

  res.render('iuran/index', {
    title: 'Matriks Tagihan Iuran',
    matrix: JSON.parse(JSON.stringify(matrix)), // ensure JSON-safe
    matrixJson: JSON.stringify(matrix),
    tahun, tahunList, types,
    rtId,
    BULAN_ID: H.BULAN_ID, BULAN_SINGKAT: H.BULAN_SINGKAT
  });
};

// ================= WARGA: tagihan sendiri + form setoran =================

function exports$_wargaData(u, tahun) {
  const tagihan = db.prepare(`
    SELECT t.*, it.nama AS jenis, it.keterangan AS type_ket
    FROM iuran_tagihan t JOIN iuran_type it ON it.id = t.iuran_type_id
    WHERE t.kk_id = ? AND (t.tahun < ? OR (t.tahun = ? AND t.bulan <= 12))
    ORDER BY t.tahun, t.bulan, it.nama`).all(u.kk_id, tahun, tahun);
  const setoran = db.prepare(`
    SELECT s.*, it.nama AS jenis FROM iuran_setoran s
    JOIN iuran_type it ON it.id = s.iuran_type_id
    WHERE s.kk_id = ? ORDER BY s.created_at DESC LIMIT 30`).all(u.kk_id);
  const kk = db.prepare('SELECT * FROM kk WHERE id = ?').get(u.kk_id);
  return { tagihan, setoran, kk };
}
exports._wargaData = exports$_wargaData;

exports.wargaHome = (req, res, tahunArg) => {
  const u = req.session.user;
  const tahun = tahunArg || parseIntSafe(req.query.tahun, new Date().getFullYear());
  const { tagihan, setoran, kk } = exports$_wargaData(u, tahun);
  const totalBelum = tagihan.filter((t) => t.status === 'Belum').reduce((a, t) => a + t.jumlah, 0);
  res.render('iuran/warga', {
    title: 'Iuran Keluarga Saya',
    kk, tagihan, setoran, totalBelum, tahun,
    BULAN_ID: H.BULAN_ID
  });
};

// POST /iuran/setor — warga mengajukan pembayaran (status Pending)
exports.setor = (req, res) => {
  const u = req.session.user;
  const ids = [].concat(req.body.tagihan_ids || []).map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x));
  const metode = ['Transfer', 'QRIS', 'Tunai'].includes(req.body.metode) ? req.body.metode : 'Transfer';
  if (!ids.length) {
    flash(res, 'Pilih minimal satu tagihan yang akan dibayar.');
    return res.redirect('/iuran');
  }
  const buktiUrl = req.file ? H.saveUpload(req.file) : '';
  const stmt = db.prepare(`
    INSERT INTO iuran_setoran (kk_id, user_id, iuran_type_id, bulan, tahun, jumlah, metode, bukti_url, catatan, status)
    VALUES (?,?,?,?,?,?,?,?,?, 'Pending')`);
  let n = 0, total = 0;
  const doSetor = db.transaction(() => {
    for (const id of ids) {
      const t = db.prepare("SELECT * FROM iuran_tagihan WHERE id = ? AND kk_id = ? AND status = 'Belum'").get(id, u.kk_id);
      if (!t) continue;
      const dup = db.prepare("SELECT id FROM iuran_setoran WHERE kk_id=? AND iuran_type_id=? AND bulan=? AND tahun=? AND status='Pending'")
        .get(t.kk_id, t.iuran_type_id, t.bulan, t.tahun);
      if (dup) continue; // sudah ada pengajuan pending untuk tagihan ini
      stmt.run(t.kk_id, u.id, t.iuran_type_id, t.bulan, t.tahun, t.jumlah, metode, buktiUrl, req.body.catatan || '');
      n++; total += t.jumlah;
    }
  });
  doSetor();
  if (!n) {
    flash(res, 'Tidak ada tagihan valid yang diajukan (mungkin sudah diajukan / sudah lunas).');
  } else {
    flash(res, `Pengajuan setoran ${n} tagihan (${H.formatRp(total)}) terkirim. Menunggu verifikasi bendahara.`);
  }
  res.redirect('/iuran');
};

// ================= MASTER JENIS IURAN (CRUD) =================

// Jenis iuran adalah milik satu RT: hanya bisa dilihat/diubah oleh pengurus RT tsb
function findTypeInScope(req, id) {
  const t = db.prepare('SELECT * FROM iuran_type WHERE id = ?').get(id);
  if (!t) return { err: 'Jenis iuran tidak ditemukan.' };
  const rtId = H.scopeRt(req);
  if (rtId != null && t.rt_id !== rtId) return { deny: true };
  return { type: t };
}

exports.master = (req, res) => {
  const rtId = H.scopeRt(req);
  const types = db.prepare(`
    SELECT t.*, rt.kode AS rt_kode FROM iuran_type t
    LEFT JOIN rt ON rt.id = t.rt_id
    WHERE (? IS NULL OR t.rt_id = ?)
    ORDER BY rt.kode, t.jenis, t.nama`).all(rtId, rtId);
  res.render('iuran/master', { title: 'Master Jenis Iuran', types, rtId });
};

exports.masterTambah = (req, res) => {
  const nama = String(req.body.nama || '').trim();
  const jenis = req.body.jenis === 'insidental' ? 'insidental' : 'rutin';
  const jumlah = Math.max(0, Math.round(Number(req.body.jumlah) || 0));
  const aktif = req.body.aktif ? 1 : 0;
  const keterangan = String(req.body.keterangan || '').trim();
  if (!nama) {
    flash(res, 'Nama jenis iuran wajib diisi.');
    return res.redirect('/iuran/master');
  }
  const rtId = targetRt(req, res, '/iuran/master');
  if (rtId == null) return;
  db.prepare('INSERT INTO iuran_type (rt_id, nama, jenis, jumlah, aktif, keterangan) VALUES (?,?,?,?,?,?)')
    .run(rtId, nama, jenis, jumlah, aktif, keterangan);
  const kode = (db.prepare('SELECT kode FROM rt WHERE id = ?').get(rtId) || {}).kode || '';
  flash(res, `Jenis iuran "${nama}" (${kode}) ditambahkan.`);
  res.redirect('/iuran/master');
};

exports.masterEdit = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = findTypeInScope(req, id);
  if (found.deny) return denyRt(res, 'Jenis iuran ini bukan milik RT Anda.');
  if (found.err) { flash(res, found.err); return res.redirect('/iuran/master'); }
  const t = found.type;
  const nama = String(req.body.nama || t.nama).trim();
  const jenis = req.body.jenis === 'insidental' ? 'insidental' : 'rutin';
  const jumlah = Math.max(0, Math.round(Number(req.body.jumlah) || 0));
  const aktif = req.body.aktif ? 1 : 0;
  const keterangan = String(req.body.keterangan || '').trim();
  // rt_id tidak dipindahkan antar RT agar tagihan/kas lama tetap konsisten
  db.prepare('UPDATE iuran_type SET nama=?, jenis=?, jumlah=?, aktif=?, keterangan=? WHERE id=?')
    .run(nama, jenis, jumlah, aktif, keterangan, id);
  flash(res, 'Jenis iuran diperbarui.');
  res.redirect('/iuran/master');
};

exports.masterHapus = (req, res) => {
  const id = parseIntSafe(req.params.id, 0);
  const found = findTypeInScope(req, id);
  if (found.deny) return denyRt(res, 'Jenis iuran ini bukan milik RT Anda.');
  if (found.err) { flash(res, found.err); return res.redirect('/iuran/master'); }
  try {
    db.prepare('DELETE FROM iuran_type WHERE id = ?').run(id);
    flash(res, 'Jenis iuran dihapus.');
  } catch (e) {
    flash(res, 'Gagal hapus: jenis iuran masih dipakai tagihan/setoran. Nonaktifkan saja (aktif = tidak).');
  }
  res.redirect('/iuran/master');
};

// ================= GENERATE TAGIHAN RUTIN =================

exports.generate = (req, res) => {
  const bulan = parseIntSafe(req.body.bulan, 0);
  const tahun = parseIntSafe(req.body.tahun, new Date().getFullYear());
  if (bulan < 1 || bulan > 12) {
    flash(res, 'Pilih bulan yang valid (1-12).');
    return res.redirect('/iuran');
  }
  // Jenis iuran rutin milik RT-nya masing-masing: KK RT 05 hanya boleh ditagih jenis RT 05.
  const rtId = H.scopeRt(req);
  const info = db.prepare(`
    INSERT OR IGNORE INTO iuran_tagihan (kk_id, iuran_type_id, bulan, tahun, jumlah)
    SELECT k.id, t.id, ?, ?, t.jumlah
    FROM kk k CROSS JOIN iuran_type t
    WHERE k.status_keluarga = 'Aktif' AND t.aktif = 1 AND t.jenis = 'rutin'
      AND t.rt_id = k.rt_id AND (? IS NULL OR k.rt_id = ?)`).run(bulan, tahun, rtId, rtId);
  flash(res, `Tagihan rutin ${H.BULAN_ID[bulan - 1]} ${tahun} dibuat: ${info.changes} tagihan baru (yang sudah ada dilewati).`);
  res.redirect('/iuran?tahun=' + tahun);
};

// ================= VERIFIKASI SETORAN =================

exports.verifikasi = (req, res) => {
  const rtId = H.scopeRt(req);
  const rb = [rtId, rtId];
  const rows = db.prepare(`
    SELECT s.*, it.nama AS jenis, k.blok, k.nomor_kk, rt.kode AS rt_kode, u.nama AS pengaju
    FROM iuran_setoran s
    JOIN iuran_type it ON it.id = s.iuran_type_id
    JOIN kk k ON k.id = s.kk_id
    LEFT JOIN rt ON rt.id = k.rt_id
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.status = 'Pending' AND (? IS NULL OR k.rt_id = ?)
    ORDER BY s.created_at`).all(...rb);
  const recent = db.prepare(`
    SELECT s.*, it.nama AS jenis, k.blok, rt.kode AS rt_kode, u.nama AS pengaju
    FROM iuran_setoran s
    JOIN iuran_type it ON it.id = s.iuran_type_id
    JOIN kk k ON k.id = s.kk_id
    LEFT JOIN rt ON rt.id = k.rt_id
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.status != 'Pending' AND (? IS NULL OR k.rt_id = ?)
    ORDER BY s.verified_at DESC LIMIT 15`).all(...rb);
  res.render('iuran/verifikasi', { title: 'Verifikasi Setoran', rows, recent, rtId, BULAN_ID: H.BULAN_ID });
};

// Setoran mengikuti RT milik KK-nya (kas per RT)
function setoranRt(s) {
  return (db.prepare('SELECT rt_id FROM kk WHERE id = ?').get(s.kk_id) || {}).rt_id || null;
}

exports.terima = (req, res) => {
  const u = req.session.user;
  const id = parseIntSafe(req.params.id, 0);
  const s = db.prepare('SELECT * FROM iuran_setoran WHERE id = ? AND status = \'Pending\'').get(id);
  if (!s) { flash(res, 'Setoran tidak ditemukan / sudah diproses.'); return res.redirect('/iuran/verifikasi'); }
  const scope = H.scopeRt(req);
  const kkRtId = setoranRt(s);
  if (scope != null && kkRtId !== scope) return denyRt(res, 'Setoran KK ini bukan milik RT Anda.');
  const kk = db.prepare('SELECT blok FROM kk WHERE id = ?').get(s.kk_id);
  const type = db.prepare('SELECT nama FROM iuran_type WHERE id = ?').get(s.iuran_type_id);

  const doTerima = db.transaction(() => {
    db.prepare(`UPDATE iuran_setoran SET status='Diterima', verifier_id=?, verified_at=datetime('now','localtime') WHERE id=?`)
      .run(u.id, id);
    const t = db.prepare('SELECT * FROM iuran_tagihan WHERE kk_id=? AND iuran_type_id=? AND bulan=? AND tahun=?')
      .get(s.kk_id, s.iuran_type_id, s.bulan, s.tahun);
    if (t) db.prepare("UPDATE iuran_tagihan SET status='Lunas', jumlah=? WHERE id=?").run(s.jumlah, t.id);
    else db.prepare("INSERT INTO iuran_tagihan (kk_id, iuran_type_id, bulan, tahun, jumlah, status) VALUES (?,?,?,?,?,'Lunas')")
      .run(s.kk_id, s.iuran_type_id, s.bulan, s.tahun, s.jumlah);
    // Kas dicatat per RT milik KK penyetor
    db.prepare('INSERT INTO kas_transaksi (rt_id, tipe, tanggal, kategori, keterangan, jumlah, bukti_url, user_id) VALUES (?,?,?,?,?,?,?,?)')
      .run(kkRtId, 'masuk', H.today(), 'Iuran',
        `Iuran ${type ? type.nama : ''} ${s.bulan}/${s.tahun} KK ${kk ? kk.blok : s.kk_id}`,
        s.jumlah, s.bukti_url || '', u.id);
    // Terbitkan nomor kuitansi
    const noKuitansi = nomorKuitansi(kkRtId, H.today());
    db.prepare("UPDATE iuran_setoran SET nomor_kuitansi=? WHERE id=?").run(noKuitansi, id);
    return noKuitansi;
  });
  const noKuitansi = doTerima();
  wa.kirimKuitansi(id, baseUrl(req)).catch((e) => console.error('WA kuitansi:', e.message));
  flash(res, `Setoran ${type ? type.nama : ''} ${s.bulan}/${s.tahun} KK ${kk ? kk.blok : ''} DITERIMA (${noKuitansi}) — kas bertambah ${H.formatRp(s.jumlah)}.`);
  res.redirect('/iuran/verifikasi');
};

exports.tolak = (req, res) => {
  const u = req.session.user;
  const id = parseIntSafe(req.params.id, 0);
  const alasan = String(req.body.alasan || '').trim() || 'Bukti transfer tidak jelas';
  const s = db.prepare('SELECT * FROM iuran_setoran WHERE id = ? AND status = \'Pending\'').get(id);
  if (!s) { flash(res, 'Setoran tidak ditemukan / sudah diproses.'); return res.redirect('/iuran/verifikasi'); }
  const scope = H.scopeRt(req);
  if (scope != null && setoranRt(s) !== scope) return denyRt(res, 'Setoran KK ini bukan milik RT Anda.');
  db.prepare(`UPDATE iuran_setoran SET status='Ditolak', verifier_id=?, verified_at=datetime('now','localtime'), catatan=? WHERE id=?`)
    .run(u.id, 'Ditolak: ' + alasan + (s.catatan ? ' | ' + s.catatan : ''), id);
  flash(res, 'Setoran ditolak. Alasan: ' + alasan);
  res.redirect('/iuran/verifikasi');
};

// ================= BAYAR TUNAI LANGSUNG (pengurus) =================

exports.bayarTunai = (req, res) => {
  const u = req.session.user;
  const id = parseIntSafe(req.params.tagihanId, 0);
  const t = db.prepare(`
    SELECT t.*, it.nama AS jenis, k.blok, k.rt_id FROM iuran_tagihan t
    JOIN iuran_type it ON it.id = t.iuran_type_id
    JOIN kk k ON k.id = t.kk_id WHERE t.id = ?`).get(id);
  if (!t) { flash(res, 'Tagihan tidak ditemukan.'); return res.redirect('/iuran'); }
  const scope = H.scopeRt(req);
  if (scope != null && t.rt_id !== scope) return denyRt(res, 'Tagihan KK ini bukan milik RT Anda.');
  if (t.status === 'Lunas') { flash(res, 'Tagihan sudah lunas.'); return res.redirect('/iuran?tahun=' + t.tahun); }
  let setoranId = null;
  const doBayar = db.transaction(() => {
    db.prepare("UPDATE iuran_tagihan SET status='Lunas' WHERE id=?").run(id);
    db.prepare('INSERT INTO kas_transaksi (rt_id, tipe, tanggal, kategori, keterangan, jumlah, user_id) VALUES (?,?,?,?,?,?,?)')
      .run(t.rt_id, 'masuk', H.today(), 'Iuran', `Iuran ${t.jenis} ${t.bulan}/${t.tahun} KK ${t.blok}`, t.jumlah, u.id);
    // Rekam sebagai setoran Tunai (Diterima) agar ada kuitansi tercetak
    setoranId = db.prepare(`
      INSERT INTO iuran_setoran (kk_id, user_id, iuran_type_id, bulan, tahun, jumlah, metode, status, verifier_id, verified_at, catatan)
      VALUES (?,?,?,?,?,?, 'Tunai', 'Diterima', ?, datetime('now','localtime'), 'Dicatat tunai (jemput bola)')`)
      .run(t.kk_id, u.id, t.iuran_type_id, t.bulan, t.tahun, t.jumlah, u.id).lastInsertRowid;
    db.prepare('UPDATE iuran_setoran SET nomor_kuitansi=? WHERE id=?').run(nomorKuitansi(t.rt_id, H.today()), setoranId);
  });
  doBayar();
  wa.kirimKuitansi(setoranId, baseUrl(req)).catch((e) => console.error('WA kuitansi:', e.message));
  // Langsung ke halaman kuitansi: bendahara jemput bola tinggal cetak di HP
  res.redirect('/iuran/kuitansi/' + setoranId + '?ok=' + encodeURIComponent(t.jenis + ' ' + t.bulan + '/' + t.tahun + ' KK ' + t.blok + ' tercatat lunas'));
};

// ================= EXPORT CSV =================

exports.exportCsv = (req, res) => {
  const tahun = parseIntSafe(req.params.tahun, new Date().getFullYear());
  const rtId = H.scopeRt(req);
  const { rows } = buildMatrix(tahun, rtId);
  const header = (rtId ? [] : ['RT']).concat(['Blok', 'Nama KK', 'No. KK'])
    .concat(H.BULAN_SINGKAT.map((b) => b + ' ' + tahun));
  const data = [header];
  for (const r of rows) {
    data.push((rtId ? [] : [r.kk.rt_kode || '-']).concat([r.kk.blok, r.kk.nama, r.kk.nomor_kk])
      .concat(r.cells.map((c) => c.st || '-')));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename=iuran-matriks-${tahun}.csv`);
  res.send(H.toCsv(data));
};

// ==================== KUITANSI (cetak thermal) ====================

exports.kuitansi = (req, res) => {
  const u = req.session.user;
  const id = parseIntSafe(req.params.id, 0);
  const s = db.prepare(`
    SELECT s.*, it.nama AS jenis, k.nomor_kk, k.blok, k.rt_id, k.alamat,
           rt.kode AS rt_kode, v.nama AS verifier
    FROM iuran_setoran s
    JOIN iuran_type it ON it.id = s.iuran_type_id
    JOIN kk k ON k.id = s.kk_id
    LEFT JOIN rt ON rt.id = k.rt_id
    LEFT JOIN users v ON v.id = s.verifier_id
    WHERE s.id = ? AND s.status = 'Diterima'`).get(id);
  if (!s) { flash(res, 'Kuitansi tidak ditemukan (setoran belum Diterima / tidak ada).'); return res.redirect('/iuran'); }
  if (u.role === 'warga') {
    if (Number(s.kk_id) !== Number(u.kk_id)) return denyRt(res, 'Kuitansi ini bukan milik Anda.');
  } else {
    const scope = H.scopeRt(req);
    if (scope != null && Number(s.rt_id) !== Number(scope)) return denyRt(res, 'Kuitansi ini milik RT lain.');
  }
  let noKuitansi = s.nomor_kuitansi;
  if (!noKuitansi) {
    noKuitansi = nomorKuitansi(s.rt_id, s.verified_at || H.today());
    db.prepare('UPDATE iuran_setoran SET nomor_kuitansi=? WHERE id=?').run(noKuitansi, id);
  }
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get();
  const kepala = db.prepare("SELECT nama FROM warga WHERE kk_id=? AND status_keluarga='Kepala Keluarga'").get(s.kk_id);
  const lebar = (String(req.query.lebar || '').replace(/[^0-9]/g, '') === '58') ? 58 : 80;
  res.render('iuran/kuitansi', {
    title: 'Kuitansi', s, noKuitansi, settings,
    kepala: kepala ? kepala.nama : '(tanpa nama)', lebar,
    ok: String(req.query.ok || ''),
  });
};

// ==================== PENGINGAT WHATSAPP (manual) ====================

exports.pengingat = (req, res) => {
  const bulan = parseIntSafe(req.body.bulan, new Date().getMonth() + 1);
  const tahun = parseIntSafe(req.body.tahun, new Date().getFullYear());
  const rtId = H.scopeRt(req);
  const c = wa.cfg();
  if (!c.enabled) {
    flash(res, 'WhatsApp belum aktif. Isi token Fonnte & aktifkan di Pengaturan › Notifikasi WhatsApp.');
    return res.redirect('/iuran');
  }
  wa.kirimPengingat(rtId, bulan, tahun, baseUrl(req)).then((r) => {
    flash(res, `Pengingat ${H.BULAN_ID[bulan - 1]} ${tahun}: ${r.sent} terkirim, ${r.skip} dilewati, ${r.fail} gagal.`);
    res.redirect('/iuran');
  }).catch((e) => { flash(res, 'Gagal mengirim pengingat: ' + e.message); res.redirect('/iuran'); });
};
