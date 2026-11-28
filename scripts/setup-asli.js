// Ganti data dummy -> struktur data asli RW 05.
// Sekali jalan:  node scripts/setup-asli.js --yes
// Tanpa --yes hanya menampilkan rencana (dry-run).
// Backup DB otomatis dibuat sebelum ada perubahan.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('../config/db');

const PASS = 'admin123'; // WAJIB diganti setelah login pertama (menu Ganti Password)
const RT_LIST = [
  { kode: 'RT 01', ketua: 'Ketua RT 01', user: 'rt01' },
  { kode: 'RT 02', ketua: 'Ketua RT 02', user: 'rt02' },
  { kode: 'RT 03', ketua: 'Ketua RT 03', user: 'rt03' },
  { kode: 'RT 04', ketua: 'Harjo', user: 'harjo' },
  { kode: 'RT 05', ketua: 'Maskuri', user: 'maskuri' },
];
const AKUN_RW = [
  { nama: 'Super Admin', username: 'superadmin' },
  { nama: 'Kobir (Ketua RW 05)', username: 'kobir' },
];

const TABLES = ['iuran_setoran', 'iuran_tagihan', 'iuran_type', 'kas_transaksi', 'surat_pengajuan',
  'ronda_jadwal', 'ronda_group', 'keamanan_log', 'pengumuman', 'aduan', 'aset_pinjam', 'aset',
  'warga', 'kk', 'users', 'rt'];

function hitung() {
  const o = {};
  TABLES.forEach((t) => { o[t] = db.prepare('SELECT COUNT(*) c FROM ' + t).get().c; });
  return o;
}

const before = hitung();
console.log('Kondisi saat ini:', JSON.stringify(before));
if (!process.argv.includes('--yes')) {
  console.log('\nDRY-RUN. Tidak ada yang diubah. Jalankan ulang dengan: node scripts/setup-asli.js --yes');
  console.log('Akan dilakukan: hapus SEMUA baris di atas, lalu buat 5 RT (01-05),');
  console.log('akun superadmin & kobir (RW), ketua per RT, dan profil settings RW 05.');
  process.exit(0);
}

// ---- backup ----
try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e) { /* db memory/journal lama */ }
const dbFile = db.name;
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backup = path.join(path.dirname(dbFile), 'data.backup-' + stamp + '.sqlite');
if (dbFile && dbFile !== ':memory:' && fs.existsSync(dbFile)) {
  fs.copyFileSync(dbFile, backup);
  console.log('Backup dibuat:', backup);
}

// ---- bersihkan file upload dummy (tanda tangan/stempel/bukti) ----
const upDir = path.join(__dirname, '..', 'public', 'uploads');
let hapusFile = 0;
if (fs.existsSync(upDir)) {
  fs.readdirSync(upDir).forEach((f) => {
    if (f === '.gitkeep') return;
    try { fs.unlinkSync(path.join(upDir, f)); hapusFile++; } catch (e) { /* file terkunci, lewati */ }
  });
}

// ---- eksekusi dalam satu transaksi ----
const run = db.transaction(() => {
  TABLES.forEach((t) => db.prepare('DELETE FROM ' + t).run());
  db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('" + TABLES.join("','") + "')").run();

  const insRt = db.prepare('INSERT INTO rt (kode, ketua, aktif) VALUES (?,?,1)');
  const hash = bcrypt.hashSync(PASS, 10);
  // akun RW (rt_id NULL)
  const insRw = db.prepare('INSERT INTO users (nama, username, password_hash, role, rt_id, aktif) VALUES (?,?,?,?,NULL,1)');
  const insRtUser = db.prepare('INSERT INTO users (nama, username, password_hash, role, rt_id, aktif) VALUES (?,?,?,?,?,1)');
  AKUN_RW.forEach((a) => insRw.run(a.nama, a.username, hash, 'admin'));
  const rtIds = {};
  RT_LIST.forEach((r) => {
    const id = insRt.run(r.kode, r.ketua).lastInsertRowid;
    rtIds[r.kode] = id;
    insRtUser.run(r.ketua, r.user, hash, 'admin', id);
  });

  db.prepare("UPDATE settings SET nama_rw='RW 05', nama_rt='RW 05', ketua_nama='Kobir', sekretaris_nama='', bendahara_nama='' WHERE id=1").run();
});
run();

const after = hitung();
console.log('\nSelesai. Kondisi baru:', JSON.stringify(after));
console.log('File upload dummy dihapus:', hapusFile);
console.log('\n=== AKUN LOGIN (password semua akun: ' + PASS + ') ===');
AKUN_RW.forEach((a) => console.log('  ' + a.username.padEnd(11) + ' = ' + a.nama + '  (tingkat RW, lihat semua RT)'));
RT_LIST.forEach((r) => console.log('  ' + r.user.padEnd(11) + ' = ' + r.ketua + '  (hanya ' + r.kode + ')'));
console.log('\nSEGERA ganti password superadmin & kobir lewat dashboard setelah login pertama.');
console.log('Data warga/KK/iuran kosong — isi lewat menu Data KK & Data Warga.');
