const db = require('../config/db');
const H = require('../utils/helpers');
const XLSX = require('xlsx');
const multer = require('multer');

const HUNIAN = ['Tetap', 'Kontrak', 'Kos'];
const STATUS_KEL = ['Kepala Keluarga', 'Istri', 'Anak', 'Famili Lain', 'Kontrak/Kos'];

// Upload file impor (CSV/XLSX/XLS) di memori, maks 3 MB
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

// ==================== IMPOR MASSAL KK & WARGA ====================

const IMPORT_HEADER = ['rt', 'nomor_kk', 'blok', 'status_hunian', 'alamat', 'nik', 'nama',
  'jenis_kelamin', 'tempat_lahir', 'tanggal_lahir', 'agama', 'pekerjaan', 'status_keluarga', 'whatsapp'];

const HEADER_MAP = {
  rt: 'rt', kode_rt: 'rt', kode: 'rt',
  nomor_kk: 'nomor_kk', no_kk: 'nomor_kk', nokk: 'nomor_kk', nomor: 'nomor_kk',
  blok: 'blok', rumah: 'blok', blok_rt: 'blok',
  status_hunian: 'status_hunian', hunian: 'status_hunian',
  alamat: 'alamat',
  nik: 'nik',
  nama: 'nama', nama_warga: 'nama', nama_lengkap: 'nama',
  jenis_kelamin: 'jenis_kelamin', jk: 'jenis_kelamin', kelamin: 'jenis_kelamin', l_p: 'jenis_kelamin',
  tempat_lahir: 'tempat_lahir', tempatlahir: 'tempat_lahir',
  tanggal_lahir: 'tanggal_lahir', tgl_lahir: 'tanggal_lahir', lahir: 'tanggal_lahir',
  agama: 'agama',
  pekerjaan: 'pekerjaan', kerja: 'pekerjaan',
  status_keluarga: 'status_keluarga', keluarga: 'status_keluarga', hubungan: 'status_keluarga', status_dalam_kk: 'status_keluarga',
  whatsapp: 'whatsapp', wa: 'whatsapp', no_hp: 'whatsapp', hp: 'whatsapp', phone: 'whatsapp', telepon: 'whatsapp',
};

function normHeader(h) {
  return String(h || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}
function cellToStr(v) {
  if (v == null) return '';
  if (v instanceof Date) { const p = (x) => String(x).padStart(2, '0'); return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`; }
  return String(v).trim();
}
function normTanggal(s) {
  s = String(s || '').trim();
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) { const [y, m, d] = s.split('-'); return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
  const m2 = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); // DD/MM/YYYY
  if (m2) return `${m2[3]}-${String(m2[2]).padStart(2, '0')}-${String(m2[1]).padStart(2, '0')}`;
  return '';
}
function normHunian(s) { const x = String(s || '').trim().toLowerCase(); return x.startsWith('kon') ? 'Kontrak' : x.startsWith('kos') ? 'Kos' : 'Tetap'; }
function normStatusKel(s) {
  const x = String(s || '').trim().toLowerCase();
  if (x.startsWith('kepala') || x === 'kk') return 'Kepala Keluarga';
  if (x.startsWith('istri')) return 'Istri';
  if (x.startsWith('anak')) return 'Anak';
  if (x.startsWith('kon') || x.startsWith('kos')) return 'Kontrak/Kos';
  return 'Famili Lain';
}
function detectDelim(text) {
  const line = (text.split(/\r?\n/)[0] || '');
  const c = { ';': (line.match(/;/g) || []).length, ',': (line.match(/,/g) || []).length, '\t': (line.match(/\t/g) || []).length };
  if (c['\t'] >= c[';'] && c['\t'] >= c[','] && c['\t'] > 0) return '\t';
  return c[';'] >= c[','] ? ';' : ',';
}
function csvToAoa(text, delim) {
  text = text.replace(/^\uFEFF/, '');
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  row.push(field); rows.push(row);
  return rows;
}
function findRt(str, rtList) {
  const s = String(str || '').toUpperCase().replace(/\s+/g, '');
  if (!s) return null;
  const hit = rtList.find((r) => r.kode.toUpperCase().replace(/\s+/g, '') === s);
  if (hit) return hit;
  const digits = s.replace(/[^0-9]/g, '').replace(/^0+/, '');
  if (digits) return rtList.find((r) => r.kode.replace(/[^0-9]/g, '').replace(/^0+/, '') === digits) || null;
  return null;
}
function aoaToRows(aoa) {
  let hi = -1;
  for (let i = 0; i < aoa.length; i++) { if (aoa[i].filter((c) => cellToStr(c) !== '').length >= 2) { hi = i; break; } }
  if (hi < 0) return { rows: [], fields: [] };
  const fields = aoa[hi].map((c) => HEADER_MAP[normHeader(cellToStr(c))] || null);
  const out = [];
  for (let i = hi + 1; i < aoa.length; i++) {
    const r = aoa[i];
    if (!r || r.every((c) => cellToStr(c) === '')) continue;
    const obj = {};
    fields.forEach((f, idx) => { if (f) obj[f] = cellToStr(r[idx]); });
    out.push(obj);
  }
  return { rows: out, fields };
}

// GET /kk/import
exports.formImport = (req, res) => {
  const rtList = db.prepare('SELECT id, kode FROM rt WHERE aktif = 1 ORDER BY kode').all();
  res.render('kk/import', { title: 'Impor KK & Warga', rtList, scope: H.scopeRt(req), hasil: null, HEADER: IMPORT_HEADER });
};

// GET /kk/import/template -> unduh CSV contoh
exports.importTemplate = (req, res) => {
  const rows = [IMPORT_HEADER,
    ['RT 05', '3213011203000001', 'A-01', 'Tetap', 'Jl. Melati No. 5', '3213011203000011', 'Joko Susilo', 'L', 'Bandung', '1980-03-12', 'Islam', 'Swasta', 'Kepala Keluarga', '081234567011'],
    ['RT 05', '3213011203000001', 'A-01', 'Tetap', 'Jl. Melati No. 5', '3213011203000012', 'Sri Lestari', 'P', 'Jakarta', '1983-07-22', 'Islam', 'Ibu Rumah Tangga', 'Istri', '081234567012'],
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=template-impor-kk-warga.csv');
  res.send(H.toCsv(rows));
};

// GET /kk/import/template-xlsx -> unduh file template Excel siap isi (root proyek)
exports.importTemplateXlsx = (req, res) => {
  const f = require('path').join(__dirname, '..', 'template-impor-kk-warga.xlsx');
  if (!require('fs').existsSync(f)) {
    flash(res, 'File template Excel tidak ditemukan di server — pakai Template CSV, atau jalankan git pull di server.');
    return res.redirect('/kk/import');
  }
  res.download(f, 'template-impor-kk-warga.xlsx');
};

// POST /kk/import  (multipart, field 'file')
exports.doImport = (req, res) => {
  const rtList = db.prepare('SELECT id, kode FROM rt WHERE aktif = 1 ORDER BY kode').all();
  const scope = H.scopeRt(req);
  const render = (hasil) => res.render('kk/import', { title: 'Impor KK & Warga', rtList, scope, hasil, HEADER: IMPORT_HEADER });

  if (!req.file) { flash(res, 'Pilih file CSV/Excel terlebih dahulu.'); return res.redirect('/kk/import'); }
  let aoa;
  try {
    if (/\.csv$/i.test(req.file.originalname)) {
      const text = req.file.buffer.toString('utf8');
      aoa = csvToAoa(text, detectDelim(text));
    } else {
      const wb = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: true });
      aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
    }
  } catch (e) { flash(res, 'Gagal membaca file: ' + e.message); return res.redirect('/kk/import'); }

  const { rows, fields } = aoaToRows(aoa);
  const need = ['nik', 'nama', 'nomor_kk'].concat(scope == null ? ['rt'] : []);
  const missing = need.filter((n) => !fields.includes(n));
  if (!rows.length) { flash(res, 'Tidak ada baris data terbaca — periksa header file.'); return res.redirect('/kk/import'); }
  if (missing.length) { flash(res, 'Kolom wajib belum ada: ' + missing.join(', ') + '. Unduh template untuk format yang benar.'); return res.redirect('/kk/import'); }

  const errors = [];
  const seenNik = new Set();
  const kkByNomor = new Map();
  let kkDibuat = 0, kkDipakai = 0, wargaDibuat = 0, wargaDilewati = 0;

  const doTx = db.transaction(() => {
    const insKk = db.prepare('INSERT INTO kk (rt_id, nomor_kk, blok, alamat, status_hunian) VALUES (?,?,?,?,?)');
    const getKk = db.prepare('SELECT * FROM kk WHERE nomor_kk = ?');
    const reAktifkan = db.prepare("UPDATE kk SET status_keluarga='Aktif', tanggal_keluar=NULL WHERE id=? AND status_keluarga!='Aktif'");
    const getNik = db.prepare('SELECT id FROM warga WHERE nik = ?');
    const insWarga = db.prepare(`INSERT INTO warga (kk_id, nik, nama, tempat_lahir, tanggal_lahir, jenis_kelamin, agama, pekerjaan, status_keluarga, whatsapp, status_kependudukan)
      VALUES (@kk_id,@nik,@nama,@tempat_lahir,@tanggal_lahir,@jenis_kelamin,@agama,@pekerjaan,@status_keluarga,@whatsapp,@status_kependudukan)`);

    rows.forEach((raw, i) => {
      const baris = i + 1;
      const nik = String(raw.nik || '').replace(/\D/g, '');
      const nama = String(raw.nama || '').trim();
      const nomor_kk = String(raw.nomor_kk || '').replace(/\D/g, '');
      if (nik.length !== 16) { errors.push({ baris, nama: nama || '-', alasan: 'NIK harus 16 digit' }); return; }
      if (!nama) { errors.push({ baris, alasan: 'Nama kosong' }); return; }
      if (!nomor_kk) { errors.push({ baris, nama, alasan: 'Nomor KK kosong' }); return; }
      let jk = String(raw.jenis_kelamin || '').trim().toUpperCase();
      jk = jk.startsWith('L') ? 'L' : (jk.startsWith('P') || jk.startsWith('W')) ? 'P' : '';
      if (!jk) { errors.push({ baris, nama, alasan: 'Jenis kelamin harus L / P' }); return; }

      let rtId = scope;
      if (rtId == null) {
        const rt = findRt(raw.rt, rtList);
        if (!rt) { errors.push({ baris, nama, alasan: 'Kolom RT kosong / RT tidak dikenali' }); return; }
        rtId = rt.id;
      }
      if (seenNik.has(nik) || getNik.get(nik)) { wargaDilewati++; return; }
      seenNik.add(nik);

      let kk = kkByNomor.get(nomor_kk);
      if (!kk) {
        const ex = getKk.get(nomor_kk);
        if (ex) {
          if (ex.rt_id != null && Number(ex.rt_id) !== Number(rtId)) { errors.push({ baris, nama, alasan: `Nomor KK ${nomor_kk} sudah terdaftar di RT lain` }); return; }
          if (ex.status_keluarga !== 'Aktif') reAktifkan.run(ex.id);
          kk = { id: ex.id }; kkDipakai++;
        } else {
          const id = insKk.run(rtId, nomor_kk, String(raw.blok || '').trim() || '-', String(raw.alamat || '').trim(), normHunian(raw.status_hunian)).lastInsertRowid;
          kk = { id }; kkDibuat++;
        }
        kkByNomor.set(nomor_kk, kk);
      }
      const hunian = normHunian(raw.status_hunian);
      insWarga.run({
        kk_id: kk.id, nik, nama,
        tempat_lahir: String(raw.tempat_lahir || '').trim(),
        tanggal_lahir: normTanggal(raw.tanggal_lahir),
        jenis_kelamin: jk,
        agama: String(raw.agama || '').trim() || 'Islam',
        pekerjaan: String(raw.pekerjaan || '').trim(),
        status_keluarga: normStatusKel(raw.status_keluarga),
        whatsapp: String(raw.whatsapp || '').trim(),
        status_kependudukan: hunian,
      });
      wargaDibuat++;
    });
    return { kkDibuat, kkDipakai, wargaDibuat, wargaDilewati, errors, totalBaris: rows.length };
  });

  render(doTx());
};
