const bcrypt = require('bcryptjs');
const db = require('../config/db');

exports.getLogin = (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.render('auth/login', { title: 'Masuk' });
};

exports.postLogin = (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const user = db.prepare('SELECT * FROM users WHERE username = ? AND aktif = 1').get(username);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Username/NIK atau password salah.') + '; Path=/');
    return res.redirect('/login');
  }
  req.session.user = { id: user.id, nama: user.nama, role: user.role, username: user.username, rt_id: user.rt_id, kk_id: user.kk_id };
  req.session.save();
  return res.redirect('/dashboard');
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

// Ganti password (semua role)
exports.postPassword = (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.user.id);
  if (!bcrypt.compareSync(String(req.body.password_lama || ''), u.password_hash)) {
    res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Password lama tidak cocok.') + '; Path=/');
    return res.redirect('/dashboard');
  }
  if (String(req.body.password_baru || '').length < 6) {
    res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Password baru minimal 6 karakter.') + '; Path=/');
    return res.redirect('/dashboard');
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(req.body.password_baru, 10), u.id);
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent('Password berhasil diganti.') + '; Path=/');
  res.redirect('/dashboard');
};
