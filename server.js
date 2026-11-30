require('./utils/env'); // baca .env sebelum konfigurasi lain
const path = require('path');
const express = require('express');
const session = require('express-session');
const { seedIfEmpty } = require('./db/seed');
const db = require('./config/db');
const H = require('./utils/helpers');

const app = express();
const PORT = process.env.PORT || 3000;

// View engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1); // di belakang nginx/Cloudflare: req.secure & req.ip mengikuti proxy

// Paksa HTTPS bila dipasang reverse proxy / Cloudflare (set FORCE_HTTPS=1 di .env)
if (process.env.FORCE_HTTPS === '1') {
  app.use((req, res, next) => {
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') return next();
    return res.redirect(301, 'https://' + req.headers.host + req.originalUrl);
  });
}

// Body & session
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(session({
  secret: process.env.SESSION_SECRET || 'rahasia-rt-digital-ganti-di-produksi',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 8 } // 8 jam
}));

// Static
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads')));
app.use(express.static(path.join(__dirname, 'public')));

// Konteks multi-tenant: setiap request diarahkan ke database organisasi milik
// user yang login (superadmin bisa "masuk sebagai" pelanggan via session.org_view).
const tenant = require('./utils/tenant');
app.use((req, res, next) => {
  const u = req.session && req.session.user;
  let orgId = null;
  if (u) orgId = (u.org_id == null ? 1 : Number(u.org_id)) || 1;
  if (u && u.is_super && req.session.org_view) orgId = Number(req.session.org_view) || orgId;
  const org = orgId ? tenant.orgById(orgId) : null;
  // Sesi pelanggan yang organisasinya sudah dihapus tidak boleh jatuh ke basis data master.
  if (u && !u.is_super && !org) return req.session.destroy(() => res.redirect('/login'));
  const active = org ? tenant.dbForOrg(org.id) : db.master;
  res.locals.org = org || null;      // pelanggan yang sedang aktif
  res.locals.orgView = !!(u && u.is_super && req.session.org_view && org); // superadmin sedang melihat sebagai pelanggan
  req.orgId = org ? Number(org.id) : null;
  db.als.run({ db: active, org: org || null }, () => next());
});

// Local: flash message sederhana via cookie
app.use((req, res, next) => {
  const m = /(?:^|;\s*)rt_flash=([^;]+)/.exec(req.headers.cookie || '');
  if (m) {
    try { req.flash = decodeURIComponent(m[1]); } catch { req.flash = ''; }
    res.setHeader('Set-Cookie', 'rt_flash=; Path=/; Max-Age=0');
  }
  res.locals.flash = req.flash || '';
  res.locals.user = (req.session && req.session.user) || null;
  res.locals.path = req.path;
  res.locals.H = H;
  res.locals.currentYear = new Date().getFullYear();
  res.locals.currentMonth = new Date().getMonth() + 1;
  if (res.locals.user) {
    res.locals.rtList = db.prepare('SELECT * FROM rt WHERE aktif = 1 ORDER BY kode').all();
    let rtScope = H.scopeRt(req);
    if (res.locals.user.role === 'warga' && res.locals.user.kk_id) {
      rtScope = (db.prepare('SELECT rt_id FROM kk WHERE id = ?').get(res.locals.user.kk_id) || {}).rt_id || null;
    }
    res.locals.rtScope = rtScope;
    res.locals.rtKode = rtScope ? (res.locals.rtList.find((r) => r.id === rtScope) || {}).kode : null;
  }
  next();
});

// Routes
const MW = require('./middleware/auth');
app.use(MW.cekLangganan); // semua halaman diblokir bila masa langganan habis

app.get('/rt/pilih/:id', (req, res, next) => {
  const u = req.session.user;
  if (!u || !(u.role === 'admin' && !u.rt_id)) return next(); // hanya pengurus RW
  req.session.rt_filter = req.params.id === 'all' ? null : parseInt(req.params.id, 10) || null;
  res.redirect(req.get('Referer') || '/dashboard');
});
app.use('/', require('./routes/auth'));
app.use('/', require('./routes/dashboard'));
app.use('/kk', require('./routes/kk'));
app.use('/warga', require('./routes/warga'));
app.use('/iuran', require('./routes/iuran'));
app.use('/pbb', require('./routes/pbb'));
app.use('/kas', require('./routes/kas'));
app.use('/surat', require('./routes/surat'));
app.use('/ronda', require('./routes/ronda'));
app.use('/aduan', require('./routes/aduan'));
app.use('/aset', require('./routes/aset'));
app.use('/pengaturan', require('./routes/pengaturan'));

// Mutasi warga (pendekatan lewat form di views warga/mutasi)
app.use('/rt-admin', require('./routes/rt'));
app.use('/mutasi', require('./routes/mutasi'));
app.use('/superadmin', require('./routes/superadmin'));

app.use((req, res) => {
  res.status(404);
  res.render('error', { title: 'Halaman Tidak Ditemukan', message: 'Halaman yang Anda cari tidak ada.' });
});

// Penanganan error tak terduga — pesan ramah, detail hanya ke log server
app.use((err, req, res, next) => {
  console.error('ERROR', req.method, req.path, '-', err.message);
  if (res.headersSent) return next(err);
  res.status(500);
  res.render('error', { title: 'Terjadi Kesalahan', message: 'Maaf, sistem sedang mengalami masalah. Coba beberapa saat lagi, dan laporkan ke pengurus bila terus terjadi.' });
});

// Auto-init database + seed saat pertama kali dijalankan
// (instance pelanggan baru: set SEED_DUMMY=0 di .env agar tanpa data demo)
if (process.env.SEED_DUMMY !== '0') seedIfEmpty();
require('./utils/superadmin').bootstrapSuperadmin();

// Scheduler pengingat iuran WhatsApp otomatis (dicek tiap jam; anti-duplikat per periode via wa_log)
// Dijalankan per organisasi aktif yang masa langganannya masih berlaku.
const wa = require('./utils/wa');
async function tickWa() {
  for (const o of tenant.orgList(true)) {
    try {
      const st = tenant.langgananStatus(o.id);
      if (!st.aktif) continue;
      await db.als.run({ db: tenant.dbForOrg(o.id), org: o }, () => wa.cekOtomatis());
    } catch (e) { console.error('Scheduler WA (' + o.kode + '):', e.message); }
  }
}
setInterval(tickWa, 60 * 60 * 1000);
setTimeout(tickWa, 30 * 1000); // cek sekali tak lama setelah start

app.listen(PORT, () => {
  console.log('============================================');
  console.log('  Sistem RT Digital berjalan di port ' + PORT);
  console.log('  Buka: http://localhost:' + PORT);
  console.log('============================================');
});
