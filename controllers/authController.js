const bcrypt = require('bcryptjs');
const db = require('../config/db');
const tenant = require('../utils/tenant');

exports.getLogin = (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.render('auth/login', { title: 'Masuk' });
};

// ---- Pembatasan percobaan login gagal (per IP + username, in-memory) ----
const MAX_GAGAL = 5;
const KUNCI_MS = 15 * 60 * 1000;
const attempts = new Map();
function flashMsg(res, msg) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
}

exports.postLogin = (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const key = (req.ip || '') + '|' + username.toLowerCase();
  const rec = attempts.get(key);
  if (rec && rec.until > Date.now()) {
    const sisa = Math.ceil((rec.until - Date.now()) / 60000);
    flashMsg(res, `Terlalu banyak percobaan gagal. Coba lagi dalam ${sisa} menit.`);
    return res.redirect('/login');
  }
  const found = tenant.findUser(username);
  const user = found && found.user.aktif === 1 ? found.user : null;
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    const r = rec || { fails: 0, until: 0 };
    r.fails += 1;
    if (r.fails >= MAX_GAGAL) { r.until = Date.now() + KUNCI_MS; r.fails = 0; }
    if (attempts.size > 5000) attempts.clear();
    attempts.set(key, r);
    flashMsg(res, 'Username/NIK atau password salah.');
    return res.redirect('/login');
  }
  attempts.delete(key);
  const masihDefault = bcrypt.compareSync('admin123', user.password_hash) || bcrypt.compareSync('warga123', user.password_hash);
  req.session.user = { id: user.id, nama: user.nama, role: user.role, username: user.username, rt_id: user.rt_id, kk_id: user.kk_id, is_super: !!user.is_super, org_id: user.is_super ? null : Number(found.org && found.org.id) || 1, org_nama: found.org ? found.org.nama : null, password_default: masihDefault };
  delete req.session.org_view;
  req.session.save();
  return res.redirect(masihDefault && user.role !== 'warga' ? '/ganti-password' : '/dashboard');
};

exports.getRegister = (req, res) => {
  const daftar = tenant.orgList(true);
  res.render('auth/register', { title: 'Registrasi', orgs: daftar, orgPilih: String(req.query.org || '') });
};

// Tentukan organisasi tujuan registrasi (form `org` = kode; otomatis bila hanya satu)
function orgRegistrasi(req) {
  const kode = String(req.body.org || req.query.org || '').trim();
  if (kode) return tenant.orgByKode(kode);
  const daftar = tenant.orgList(true);
  return daftar.length === 1 ? daftar[0] : null;
}

// Warga daftar sendiri dengan mencocokkan NIK / nomor HP + KK yang terdaftar
exports.postRegister = (req, res) => {
  const back = (msg) => {
    res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
    return res.redirect('/register');
  };
  const org = orgRegistrasi(req);
  if (!org) {
    const daftar = tenant.orgList(true);
    return back(daftar.length > 1 ? 'Pilih lingkungan RW Anda terlebih dahulu.' : 'Belum ada lingkungan terdaftar. Hubungi pemilik aplikasi.');
  }
  const pass = String(req.body.password || '');
  if (pass.length < 6) return back('Password minimal 6 karakter.');
  const d = tenant.dbForOrg(org.id);
  const nikHp = String(req.body.nik_hp || '').trim();
  const w = d.prepare('SELECT w.*, k.nomor_kk, k.rt_id FROM warga w JOIN kk k ON k.id = w.kk_id WHERE w.nik = ? OR w.whatsapp = ?').get(nikHp, nikHp);
  if (!w) return back('NIK / Nomor HP tidak terdaftar di lingkungan ' + org.nama + '. Hubungi Sekretaris RT.');
  const batas = tenant.bisaTambahAkun(org.id);
  if (!batas.ok) return back(batas.reason);
  if (d.prepare('SELECT id FROM users WHERE username = ?').get(nikHp) || tenant.usernameTaken(nikHp)) {
    res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Akun untuk NIK/HP ini sudah ada. Silakan login (password default: warga123).') + '; Path=/');
    return res.redirect('/login');
  }
  d.prepare('INSERT INTO users (nama, username, password_hash, role, rt_id, kk_id, phone) VALUES (?,?,?,?,?,?,?)')
    .run(w.nama, nikHp, bcrypt.hashSync(pass, 10), 'warga', w.rt_id || null, w.kk_id, w.whatsapp || '');
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Registrasi berhasil. Silakan login.') + '; Path=/');
  return res.redirect('/login');
};

exports.logout = (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
};

// Halaman ganti password (semua role) — juga tujuan paksa saat password masih default
exports.getGantiPassword = (req, res) => {
  res.render('auth/ganti-password', { title: 'Ganti Password' });
};

// Ganti password (semua role)
exports.postPassword = (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.user.id);
  if (!bcrypt.compareSync(String(req.body.password_lama || ''), u.password_hash)) {
    flashMsg(res, 'Password lama tidak cocok.');
    return res.redirect('/ganti-password');
  }
  const baru = String(req.body.password_baru || '');
  if (baru.length < 6) {
    flashMsg(res, 'Password baru minimal 6 karakter.');
    return res.redirect('/ganti-password');
  }
  if (baru === 'admin123' || baru === 'warga123') {
    flashMsg(res, 'Password baru tidak boleh memakai password bawaan.');
    return res.redirect('/ganti-password');
  }
  const ulangi = req.body.password_ulangi == null ? null : String(req.body.password_ulangi);
  if (ulangi != null && ulangi !== baru) {
    flashMsg(res, 'Password baru dan ulangi tidak sama.');
    return res.redirect('/ganti-password');
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(baru, 10), u.id);
  req.session.user.password_default = false;
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Password berhasil diganti.') + '; Path=/');
  res.redirect('/dashboard');
};
