// Utilitas multi-tenant: satu aplikasi, banyak RW pelanggan.
// Database master menyimpan tabel `organisasi`; tiap pelanggan baru mendapat
// file SQLite sendiri (orgs/org-N.sqlite) yang dibangun dari db/schema.sql.
// config/db.js merutekan query lewat AsyncLocalStorage sehingga controller
// lama tidak perlu tahu tentang organisasi.
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const dbMod = require('../config/db');

const master = dbMod.master;
const ORG_DIR = dbMod.ORG_DIR;
const ROOT = path.join(__dirname, '..');
const schema = fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8');

const cache = new Map(); // orgId -> Database

function slug(nama, fallback) {
  const s = String(nama || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  return s || fallback;
}

// Lokasi file DB untuk satu baris organisasi
function dbFileFor(org) {
  if (!org || org.db === 'master') return dbMod.DB_PATH;
  return path.join(ORG_DIR, org.db + '.sqlite');
}

// Database aktif untuk satu organisasi (0/null = master)
function dbForOrg(orgId) {
  const id = orgId == null ? null : Number(orgId);
  if (id == null || id === 1) return master;
  if (cache.has(id)) return cache.get(id);
  const org = master.prepare('SELECT * FROM organisasi WHERE id=?').get(id);
  if (!org) return null;
  const file = dbFileFor(org);
  if (!fs.existsSync(file)) {
    // File hilang (mis. belum pernah dibuat) -> bangun dari schema agar aplikasi tetap hidup
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const d = new Database(file);
    d.pragma('journal_mode = WAL');
    d.pragma('foreign_keys = ON');
    d.exec(schema);
    if (d.prepare('SELECT COUNT(*) c FROM settings').get().c === 0) d.prepare('INSERT INTO settings (id) VALUES (1)').run();
    cache.set(id, d);
    return d;
  }
  const d = new Database(file);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  // Pelanggan lama dibuat sebelum ada tabel baru (mis. pbb): jalankan ulang schema
  // yang seluruhnya CREATE ... IF NOT EXISTS supaya DB pelanggan ikut naik sendiri.
  try { d.exec(schema); } catch (e) { console.error('Migrasi schema ' + org.db + ':', e.message); }
  cache.set(id, d);
  return d;
}

function orgById(id) {
  if (id == null) return null;
  return master.prepare('SELECT * FROM organisasi WHERE id=?').get(Number(id)) || null;
}

function orgByKode(kode) {
  const k = String(kode || '').trim().toLowerCase();
  if (!k) return null;
  return master.prepare('SELECT * FROM organisasi WHERE lower(kode)=?').get(k) || null;
}

// Daftar organisasi untuk panel / login
function orgList(aktifSaja) {
  return master.prepare(
    `SELECT * FROM organisasi ${aktifSaja ? 'WHERE aktif=1' : ''} ORDER BY id`
  ).all();
}

// Username unik secara global: periksa master lalu seluruh DB organisasi
function usernameTaken(username, kecuali) {
  const u = String(username || '').trim();
  if (!u) return false;
  const cek = (d) => {
    try { return !!d.prepare('SELECT id FROM users WHERE username=? COLLATE NOCASE').get(u); }
    catch (e) { return false; }
  };
  if (kecuali && kecuali.org_id != null) {
    const own = dbForOrg(kecuali.org_id);
    if (own && own.prepare('SELECT id FROM users WHERE username=? COLLATE NOCASE AND id<>?').get(u, kecuali.user_id)) return true;
    for (const o of orgList(true)) {
      if (Number(o.id) === Number(kecuali.org_id)) continue;
      if (cek(dbForOrg(o.id))) return true;
    }
    return false;
  }
  for (const o of orgList(true)) if (cek(dbForOrg(o.id))) return true;
  return false;
}

// Jumlah akun (kecuali superadmin) dalam satu organisasi
function akunCount(orgId) {
  const d = dbForOrg(orgId);
  if (!d) return 0;
  return d.prepare('SELECT COUNT(*) c FROM users WHERE COALESCE(is_super,0)=0').get().c;
}

function bisaTambahAkun(orgId) {
  const o = orgById(orgId);
  if (!o) return { ok: false, reason: 'Organisasi tidak dikenal.' };
  const n = akunCount(orgId);
  if (o.max_akun != null && n >= o.max_akun) {
    return { ok: false, reason: `Batas ${o.max_akun} akun untuk lingkungan ini tercapai. Hubungi pemilik aplikasi untuk penambahan.`, n };
  }
  return { ok: true, n };
}

// Status langganan per organisasi. Kembali { aktif, sisa, sampai }
function langgananStatus(orgId) {
  const o = orgById(orgId);
  if (!o) return { aktif: true, tanpaBatas: true };
  const tgl = o.langganan_sampai ? String(o.langganan_sampai).slice(0, 10) : '';
  if (!o.aktif) return { aktif: false, nonaktif: true, tanpaBatas: !tgl, sampai: tgl, sisa: 0, org: o };
  if (!tgl) return { aktif: true, tanpaBatas: true, org: o };
  const end = new Date(tgl + 'T23:59:59');
  const aktif = !isNaN(end.getTime()) && end >= new Date();
  const sisa = Math.ceil((end.getTime() - Date.now()) / 86400000);
  return { aktif, tanpaBatas: false, sampai: tgl, sisa, org: o };
}

// Cari user untuk login: superadmin di master, lalu organisasi aktif satu per satu.
// Return { user, org } atau null. org = baris organisasi (null utk super tanpa org).
function findUser(username) {
  const u = String(username || '').trim();
  if (!u) return null;
  const stmt = 'SELECT * FROM users WHERE (username=? OR phone=?) COLLATE NOCASE LIMIT 1';
  // 1) master: superadmin + akun organisasi pertama
  const row = master.prepare(stmt).get(u, u);
  if (row) {
    if (row.is_super) return { user: row, org: null };
    const org1 = orgById(1);
    if (org1 && org1.aktif) return { user: row, org: org1 };
  }
  // 2) organisasi lain
  for (const o of orgList(true)) {
    if (Number(o.id) === 1) continue;
    const d = dbForOrg(o.id);
    if (!d) continue;
    const r2 = d.prepare(stmt).get(u, u);
    if (r2) return { user: r2, org: o };
  }
  return null;
}

// Pelanggan baru: baris organisasi + file DB sendiri + settings + akun admin RW.
function createOrg(data) {
  const nama = String(data.nama || '').trim();
  const kode = slug(data.kode || nama, '');
  if (!nama) return { error: 'Nama lingkungan wajib diisi.' };
  if (!kode) return { error: 'Kode tidak valid (gunakan huruf/angka, mis. "sejati").' };
  if (master.prepare('SELECT id FROM organisasi WHERE kode=?').get(kode)) return { error: 'Kode "' + kode + '" sudah dipakai.' };
  const maxAkun = data.max_akun == null || String(data.max_akun).trim() === '' ? null
    : Math.max(1, parseInt(data.max_akun, 10) || 0) || null;
  const sampai = String(data.langganan_sampai || '').trim().slice(0, 10) || null;
  if (sampai && !/^\d{4}-\d{2}-\d{2}$/.test(sampai)) return { error: 'Tanggal langganan tidak valid.' };

  const adminUser = slug(data.admin_username || (kode + '-admin'), '');
  const adminPass = String(data.admin_password || '').trim() || 'admin123';
  if (adminPass.length < 6) return { error: 'Password admin minimal 6 karakter.' };
  if (usernameTaken(adminUser)) return { error: 'Username admin "' + adminUser + '" sudah dipakai pelanggan lain.' };

  const info = master.prepare(
    'INSERT INTO organisasi (nama, kode, db, max_akun, langganan_sampai, langganan_catatan) VALUES (?,?,?,?,?,?)'
  ).run(nama, kode, 'pending', maxAkun, sampai, String(data.catatan || '').trim());
  const orgId = Number(info.lastInsertRowid);
  const dbNama = 'org-' + orgId;
  master.prepare('UPDATE organisasi SET db=? WHERE id=?').run(dbNama, orgId);

  fs.mkdirSync(ORG_DIR, { recursive: true });
  const file = path.join(ORG_DIR, dbNama + '.sqlite');
  const d = new Database(file);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  try {
    d.exec(schema);
    if (d.prepare('SELECT COUNT(*) c FROM settings').get().c === 0) d.prepare('INSERT INTO settings (id) VALUES (1)').run();
    d.prepare('UPDATE settings SET nama_rt=?, nama_rw=? WHERE id=1').run(nama, nama);
    d.prepare('INSERT INTO users (nama, username, password_hash, role, rt_id, is_super) VALUES (?,?,?, \'admin\', NULL, 0)')
      .run(String(data.admin_nama || nama).trim(), adminUser, bcrypt.hashSync(adminPass, 10));
    const rtKode = String(data.rt_awal || 'RT 01').trim();
    if (rtKode) d.prepare('INSERT INTO rt (kode, aktif) VALUES (?,1)').run(rtKode);
  } catch (e) {
    d.close();
    try { fs.unlinkSync(file); } catch (e2) { /* abaikan */ }
    master.prepare('DELETE FROM organisasi WHERE id=?').run(orgId);
    return { error: 'Gagal membuat basis data pelanggan: ' + e.message };
  }
  cache.set(orgId, d);
  const org = orgById(orgId);
  return { ok: true, org, admin: { username: adminUser, password: adminPass } };
}

// ===== Pemakaian disk & penghapusan pelanggan =====
function ukuran(p) {
  let s;
  try { s = fs.statSync(p); } catch (e) { return 0; }
  if (!s.isDirectory()) return s.size;
  let t = 0;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) t += ukuran(path.join(p, e.name));
  return t;
}

// File cadangan hasil scripts/backup.js milik satu pelanggan. Setelah baris organisasi
// dihapus, cron backup tidak lagi memangkas file-file ini, jadi bisa menumpuk selamanya.
function fileCadangan(orgId) {
  const pola = new RegExp('-org' + Number(orgId) + '\\.sqlite(-wal|-shm)?$');
  try {
    return fs.readdirSync(path.join(ROOT, 'backup')).filter((f) => pola.test(f)).map((f) => path.join(ROOT, 'backup', f));
  } catch (e) { return []; }
}

// Perkiraan disk yang dipakai satu pelanggan: file DB + upload + cadangan.
// Lingkungan bawaan (db='master') tidak dipisah, jadi tidak dihitung.
function diskOrg(orgId) {
  const o = orgById(orgId);
  if (!o || o.db === 'master') return null;
  const file = dbFileFor(o);
  const basis = ['', '-wal', '-shm'].reduce((a, suf) => a + ukuran(file + suf), 0);
  const upload = ukuran(path.join(ROOT, 'public', 'uploads', 'org-' + o.id));
  const cadangan = fileCadangan(o.id).reduce((a, f) => a + ukuran(f), 0);
  return { basis, upload, cadangan, total: basis + upload + cadangan };
}

// Hapus permanen satu pelanggan: tutup koneksi, buang file basis data + upload
// (+ cadangan bila diminta), lalu hapus baris organisasinya.
function deleteOrg(orgId, opsi) {
  const o = orgById(orgId);
  if (!o) return { error: 'Pelanggan tidak ditemukan.' };
  if (o.db === 'master' || Number(o.id) === 1) return { error: 'Lingkungan bawaan (data master) tidak bisa dihapus dari panel.' };
  const id = Number(o.id);
  const d = cache.get(id);
  if (d) { try { d.close(); } catch (e) { /* sudah tertutup */ } cache.delete(id); }
  const disk = diskOrg(id) || { basis: 0, upload: 0, cadangan: 0 };
  const file = dbFileFor(o);
  for (const suf of ['', '-wal', '-shm']) {
    const p = file + suf;
    if (!fs.existsSync(p)) continue;
    try { fs.unlinkSync(p); } catch (e) { return { error: 'Basis data masih terpakai (' + path.basename(p) + '), coba lagi sebentar.' }; }
  }
  try { fs.rmSync(path.join(ROOT, 'public', 'uploads', 'org-' + id), { recursive: true, force: true, maxRetries: 3 }); }
  catch (e) { /* folder upload tetap ada, baris organisasi tetap dihapus */ }
  const mauCadangan = !!(opsi && opsi.cadangan);
  for (const f of mauCadangan ? fileCadangan(id) : []) {
    try { fs.unlinkSync(f); } catch (e) { /* cadangan tidak bisa dihapus, abaikan */ }
  }
  master.prepare('DELETE FROM organisasi WHERE id=?').run(id);
  return { ok: true, org: o, freed: disk.basis + disk.upload + (mauCadangan ? disk.cadangan : 0) };
}

module.exports = {
  master, ORG_DIR, dbForOrg, dbFileFor, orgById, orgByKode, orgList,
  usernameTaken, akunCount, bisaTambahAkun, langgananStatus, findUser, createOrg, slug,
  diskOrg, deleteOrg,
};
