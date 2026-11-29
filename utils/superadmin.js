// Bootstrap akun pemilik aplikasi (superadmin) — dipanggil dari server.js setiap boot.
// Username SUPERADMIN_USERNAME (default 'superadmin') dipromosikan otomatis;
// bila belum ada dan SUPERADMIN_PASSWORD diisi, akun dibuat dari .env.
const bcrypt = require('bcryptjs');
const db = require('../config/db');

function bootstrapSuperadmin() {
  const uname = process.env.SUPERADMIN_USERNAME || 'superadmin';
  const u = db.prepare('SELECT id, is_super FROM users WHERE username = ?').get(uname);
  if (u) {
    if (!u.is_super) {
      db.prepare('UPDATE users SET is_super = 1 WHERE id = ?').run(u.id);
      console.log(`Akun '${uname}' dipromosikan menjadi superadmin (pemilik aplikasi).`);
    }
    return;
  }
  if (process.env.SUPERADMIN_PASSWORD) {
    db.prepare("INSERT INTO users (nama, username, password_hash, role, rt_id, is_super) VALUES (?,?,?,?,NULL,1)")
      .run('Pemilik Aplikasi', uname, bcrypt.hashSync(process.env.SUPERADMIN_PASSWORD, 10), 'admin');
    console.log(`Akun superadmin '${uname}' dibuat dari .env.`);
  }
}

module.exports = { bootstrapSuperadmin };
