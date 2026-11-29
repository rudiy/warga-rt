const bcrypt = require('bcryptjs');
const db = require('../config/db');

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
  const user = db.prepare('SELECT * FROM users WHERE username = ? AND aktif = 1').get(username);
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
  req.session.user = { id: user.id, nama: user.nama, role: user.role, username: user.username, rt_id: user.rt_id, kk_id: user.kk_id, is_super: !!user.is_super, password_default: masihDefault };
  req.session.save();
  return res.redirect(masihDefault && user.role !== 'warga' ? '/ganti-password' : '/dashboard');
};

exports.getRegister = (req, res) => {
  res.render('auth/register', { title: 'Registrasi' });
};

// Warga daftar sendiri dengan mencocokkan NIK / nomor HP + KK yang terdaftar
exports.postRegister = (req, res) => {
  const nikHp = String(req.body.nik_hp || '').trim();
  const pass = String(req.body.password || '');
  if (pass.length < 6) {
    res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Password minimal 6 karakter.') + '; Path=/');
    return res.redirect('/register');
  }
  const w = db.prepare('SELECT w.*, k.nomor_kk FROM warga w JOIN kk k ON k.id = w.kk_id WHERE w.nik = ? OR w.whatsapp = ?').get(nikHp, nikHp);
  if (!w) {
    res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('NIK / Nomor HP tidak terdaftar. Hubungi Sekretaris RT.') + '; Path=/');
    return res.redirect('/register');
  }
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(nikHp)) {
    res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Akun untuk NIK/HP ini sudah ada. Silakan login (password default: warga123).') + '; Path=/');
    return res.redirect('/login');
  }
  db.prepare('INSERT INTO users (nama, username, password_hash, role, kk_id, phone) VALUES (?,?,?,?,?,?)')
    .run(w.nama, nikHp, bcrypt.hashSync(pass, 10), 'warga', w.kk_id, w.whatsapp || '');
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
