const crypto = require('crypto');
const H = require('../utils/helpers');
const tenant = require('../utils/tenant');
const master = tenant.master;

// Daftar kata untuk kode pelanggan yang mudah diingat & dibaca
const KATA = ['harapan', 'sejati', 'asri', 'griya', 'indah', 'damai', 'makmur', 'sinar', 'cendana', 'teratai',
  'anggrek', 'kirana', 'prima', 'utama', 'budi', 'citra', 'darma', 'fajar', 'galih', 'imran', 'jaya',
  'kencana', 'lestari', 'nidya', 'pandawa', 'ratih', 'tirta', 'wira', 'yoga', 'adi', 'bakti', 'mulya'];
const HURUF = 'abcdefghijkmnpqrstuvwxyz23456789';

function acakAngka(min, max) { return crypto.randomInt(min, max + 1); }
function acakPassword(n) {
  let s = '';
  for (let i = 0; i < n; i++) s += HURUF[acakAngka(0, HURUF.length - 1)];
  return s;
}

// GET /superadmin/kode-baru — kode login + username + password yang masih bebas
// Bila ?kode= diisi, kode itu dipakai asal belum digunakan pelanggan lain.
exports.getKodeBaru = (req, res) => {
  const minta = tenant.slug(String(req.query.kode || ''), '');
  let kode = '';
  if (minta && !master.prepare('SELECT id FROM organisasi WHERE kode=?').get(minta)) {
    kode = minta;
  } else {
    for (let i = 0; i < 60 && !kode; i++) {
      const c = KATA[acakAngka(0, KATA.length - 1)] + '-' + acakAngka(100, 999);
      if (!master.prepare('SELECT id FROM organisasi WHERE kode=?').get(c)) kode = c;
    }
  }
  let username = '';
  for (let i = 0; i < 60 && !username; i++) {
    const c = kode + '-admin' + (i ? acakAngka(10, 99) : '');
    if (!tenant.usernameTaken(c)) username = c;
  }
  res.json({ kode, username, password: acakPassword(10) });
};

function flashBack(res, msg, to) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect(to);
}

function tambahBulan(dariIso, n) {
  const d = new Date((dariIso || H.today()) + 'T00:00:00');
  const hari = d.getDate();
  d.setMonth(d.getMonth() + n);
  if (d.getDate() < hari) d.setDate(0); // 31 Jan + 1 bln -> 28/29 Feb
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseTanggal(v) {
  const t = String(v || '').trim().slice(0, 10);
  if (!t) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
}

// Statistik pemakaian satu organisasi (DB-nya sendiri)
function statsOrg(orgId) {
  const d = tenant.dbForOrg(orgId);
  if (!d) return null;
  const c = (sql) => { try { return d.prepare(sql).get().c; } catch (e) { return 0; } };
  return {
    rt: c("SELECT COUNT(*) c FROM rt WHERE aktif=1"),
    kk: c('SELECT COUNT(*) c FROM kk'),
    warga: c('SELECT COUNT(*) c FROM warga'),
    akun: tenant.akunCount(orgId),
    disk: tenant.diskOrg(orgId),
  };
}

// Kegiatan pelanggan = baris yang benar-benar ditulis pengurus/warga lewat aplikasi.
// Sengaja tidak memasukkan wa_log (dikirim sistem), users/kk/warga (diisi saat
// onboarding), dan tidak menambah kolom baru: datanya sudah ada di DB tiap pelanggan.
const KEGIATAN_TABEL = [
  ['iuran_setoran', 'setoran warga'],
  ['kas_transaksi', 'transaksi kas'],
  ['surat_pengajuan', 'pengajuan surat'],
  ['aduan', 'aduan warga'],
  ['pengumuman', 'pengumuman'],
  ['keamanan_log', 'log ronda/keamanan'],
  ['pbb', 'data PBB'],
];
const HARI_AKTIF = 30;

function aktivitasOrg(orgId) {
  const d = tenant.dbForOrg(orgId);
  if (!d) return null;
  try {
    const ada = new Set(d.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
    const bagian = KEGIATAN_TABEL.filter(([t]) => ada.has(t));
    if (!bagian.length) return null;
    const uni = bagian.map(([t, label]) => `SELECT created_at ts, '${label}' asal FROM ${t}`).join(' UNION ALL ');
    const terakhir = d.prepare(
      `SELECT ts, asal, CAST(julianday('now','localtime') - julianday(ts) AS INTEGER) umur
         FROM (${uni}) ORDER BY ts DESC LIMIT 1`).get();
    const jumlah = d.prepare(
      `SELECT COUNT(*) c FROM (${uni}) WHERE ts >= datetime('now','localtime', '-${HARI_AKTIF} day')`).get().c;
    const hari = terakhir ? terakhir.umur : null;
    return {
      ts: terakhir ? terakhir.ts : '',
      asal: terakhir ? terakhir.asal : '',
      hari,
      jumlah30: jumlah,
      aktif: hari != null && hari <= HARI_AKTIF,
    };
  } catch (e) {
    console.error('Hitung kegiatan org ' + orgId + ':', e.message);
    return null;
  }
}

// GET /superadmin — daftar pelanggan + form tambah
exports.getIndex = (req, res) => {
  const minta = String(req.query.kegiatan || '');
  const filter = minta === 'aktif' || minta === 'sepi' ? minta : '';
  const semua = tenant.orgList(false).map((o) => {
    const st = tenant.langgananStatus(o.id);
    return Object.assign({}, o, {
      stats: statsOrg(o.id),
      aktivitas: aktivitasOrg(o.id),
      habis: !st.aktif,
      tanpaBatas: st.tanpaBatas,
      sisa: st.sisa,
      viewing: Number(req.session.org_view || 0) === Number(o.id),
    });
  });
  const nAktif = semua.filter((o) => o.aktivitas && o.aktivitas.aktif).length;
  const daftar = !filter ? semua
    : filter === 'aktif' ? semua.filter((o) => o.aktivitas && o.aktivitas.aktif)
    : semua.filter((o) => !(o.aktivitas && o.aktivitas.aktif));
  res.render('superadmin/index', {
    title: 'Pelanggan & Langganan',
    daftar,
    nAktif,
    nTotal: semua.length,
    filter,
    hariAktif: HARI_AKTIF,
    today: H.today(),
    viewing: req.session.org_view ? tenant.orgById(req.session.org_view) : null,
    hasil: req.session.org_hasil || null,
  });
  delete req.session.org_hasil;
};

// POST /superadmin/org/tambah — buat pelanggan baru (DB sendiri + akun admin RW)
exports.postOrgTambah = (req, res) => {
  const r = tenant.createOrg({
    nama: req.body.nama,
    kode: req.body.kode,
    max_akun: req.body.max_akun,
    langganan_sampai: req.body.langganan_sampai,
    catatan: req.body.catatan,
    admin_nama: req.body.admin_nama,
    admin_username: req.body.admin_username,
    admin_password: req.body.admin_password,
    rt_awal: req.body.rt_awal,
  });
  if (r.error) return flashBack(res, r.error, '/superadmin');
  req.session.org_hasil = { nama: r.org.nama, kode: r.org.kode, admin: r.admin };
  return flashBack(res, 'Pelanggan "' + r.org.nama + '" dibuat. kredensial admin ada di panel.', '/superadmin');
};

// POST /superadmin/org/edit/:id — ubah nama/kode/batas akun/catatan/aktif
exports.postOrgEdit = (req, res) => {
  const o = tenant.orgById(req.params.id);
  if (!o) return flashBack(res, 'Pelanggan tidak ditemukan.', '/superadmin');
  const nama = String(req.body.nama || '').trim() || o.nama;
  const kode = tenant.slug(req.body.kode || o.kode, o.kode);
  if (master.prepare('SELECT id FROM organisasi WHERE kode=? AND id<>?').get(kode, o.id)) {
    return flashBack(res, 'Kode "' + kode + '" sudah dipakai pelanggan lain.', '/superadmin');
  }
  // Field yang tidak dikirim = pertahankan nilai lama
  const maxRaw = req.body.max_akun === undefined ? String(o.max_akun == null ? '' : o.max_akun) : String(req.body.max_akun).trim();
  const maxAkun = maxRaw === '' ? null : Math.max(1, parseInt(maxRaw, 10) || 0) || null;
  const sampai = parseTanggal(req.body.langganan_sampai === undefined ? o.langganan_sampai : req.body.langganan_sampai);
  if (sampai === null) return flashBack(res, 'Format tanggal langganan tidak valid.', '/superadmin');
  const n = tenant.akunCount(o.id);
  if (maxAkun != null && n > maxAkun) {
    return flashBack(res, 'Batas ' + maxAkun + ' akun lebih kecil dari ' + n + ' akun yang sudah ada.', '/superadmin');
  }
  // <select> mengirim "0"/"1" sebagai string — "0" harus dianggap nonaktif
  const aktifVal = req.body.aktif === undefined ? o.aktif : (String(req.body.aktif) === '0' || req.body.aktif === '' ? 0 : 1);
  const catatan = req.body.catatan === undefined ? (o.langganan_catatan || '') : String(req.body.catatan).trim().slice(0, 300);
  master.prepare('UPDATE organisasi SET nama=?, kode=?, max_akun=?, langganan_sampai=?, langganan_catatan=?, aktif=? WHERE id=?')
    .run(nama, kode, maxAkun, sampai || null, catatan, aktifVal, o.id);
  return flashBack(res, 'Data pelanggan "' + nama + '" diperbarui.', '/superadmin');
};

// POST /superadmin/org/perpanjang/:id — +1/+3/+6/+12 bulan atau tanggal manual
exports.postOrgPerpanjang = (req, res) => {
  const o = tenant.orgById(req.params.id);
  if (!o) return flashBack(res, 'Pelanggan tidak ditemukan.', '/superadmin');
  let baru;
  const manual = parseTanggal(req.body.langganan_sampai);
  if (manual === null) return flashBack(res, 'Format tanggal tidak valid.', '/superadmin');
  if (manual) {
    baru = manual;
  } else {
    const n = parseInt(req.body.bulan, 10);
    if (![1, 3, 6, 12].includes(n)) return flashBack(res, 'Perpanjangan tidak dikenal.', '/superadmin');
    const st = tenant.langgananStatus(o.id);
    const basis = st.tanpaBatas || !st.sampai || st.sampai < H.today() ? H.today() : st.sampai;
    baru = tambahBulan(basis, n);
  }
  master.prepare('UPDATE organisasi SET langganan_sampai=? WHERE id=?').run(baru, o.id);
  return flashBack(res, o.nama + ': masa aktif sampai ' + H.fmtDate(baru) + '.', '/superadmin');
};

// POST /superadmin/org/hapus-batas/:id — akses tanpa batas
exports.postOrgHapusBatas = (req, res) => {
  const o = tenant.orgById(req.params.id);
  if (!o) return flashBack(res, 'Pelanggan tidak ditemukan.', '/superadmin');
  master.prepare('UPDATE organisasi SET langganan_sampai=NULL WHERE id=?').run(o.id);
  return flashBack(res, o.nama + ': langganan tanpa batas waktu.', '/superadmin');
};

// POST /superadmin/org/reset/:id — reset password admin utama pelanggan
exports.postOrgReset = (req, res) => {
  const o = tenant.orgById(req.params.id);
  if (!o) return flashBack(res, 'Pelanggan tidak ditemukan.', '/superadmin');
  const bcrypt = require('bcryptjs');
  const pass = String(req.body.password || '').trim();
  if (pass.length < 6) return flashBack(res, 'Password minimal 6 karakter.', '/superadmin');
  const d = tenant.dbForOrg(o.id);
  const admin = d.prepare("SELECT id, username FROM users WHERE role='admin' AND rt_id IS NULL AND COALESCE(is_super,0)=0 ORDER BY id LIMIT 1").get();
  if (!admin) return flashBack(res, 'Akun admin RW untuk pelanggan ini tidak ditemukan.', '/superadmin');
  d.prepare('UPDATE users SET password_hash=?, aktif=1 WHERE id=?').run(bcrypt.hashSync(pass, 10), admin.id);
  return flashBack(res, 'Password akun "' + admin.username + '" berhasil direset.', '/superadmin');
};

// POST /superadmin/org/hapus/:id — hapus pelanggan permanen + bebaskan disk
// (file basis data orgs/org-N.sqlite, folder upload, dan opsional file cadangan).
exports.postOrgHapus = (req, res) => {
  const o = tenant.orgById(req.params.id);
  if (!o) return flashBack(res, 'Pelanggan tidak ditemukan.', '/superadmin');
  const kode = String(o.kode || '').toLowerCase();
  if (String(req.body.konfirmasi || '').trim().toLowerCase() !== kode) {
    return flashBack(res, 'Penghapusan dibatalkan — tulis kode "' + o.kode + '" persis untuk memastikan.', '/superadmin');
  }
  const r = tenant.deleteOrg(o.id, { cadangan: !!req.body.cadangan });
  if (r.error) return flashBack(res, r.error, '/superadmin');
  if (Number(req.session.org_view || 0) === Number(o.id)) {
    delete req.session.org_view;
    req.session.save();
  }
  return flashBack(res, 'Pelanggan "' + o.nama + '" dihapus beserta basis datanya. Disk dibebaskan ' + H.fmtBytes(r.freed) + '.', '/superadmin');
};

// POST /superadmin/org/masuk/:id — lihat & kelola sebagai pelanggan (impersonate)
exports.postOrgMasuk = (req, res) => {
  const o = tenant.orgById(req.params.id);
  if (!o) return flashBack(res, 'Pelanggan tidak ditemukan.', '/superadmin');
  req.session.org_view = Number(o.id);
  req.session.save();
  return flashBack(res, 'Anda sedang masuk sebagai ' + o.nama + '.', '/dashboard');
};

// POST /superadmin/org/keluar — kembali ke lingkungan pemilik aplikasi
exports.postOrgKeluar = (req, res) => {
  delete req.session.org_view;
  req.session.save();
  return flashBack(res, 'Keluar dari mode pelanggan.', '/superadmin');
};
