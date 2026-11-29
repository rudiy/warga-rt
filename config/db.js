require('../utils/env');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data.sqlite');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Auto-migration: jalankan skema saat aplikasi pertama kali dijalankan
const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
db.exec(schema);

// Pastikan baris settings ada
if (db.prepare('SELECT COUNT(*) AS c FROM settings').get().c === 0) {
  db.prepare('INSERT INTO settings (id) VALUES (1)').run();
}

function hasCol(table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}

// Kolom tanda tangan & stempel per RT (tambah in-place pada DB yang sudah ada)
for (const col of ['ttd_url', 'stempel_url']) {
  if (!hasCol('rt', col)) db.prepare(`ALTER TABLE rt ADD COLUMN ${col} TEXT DEFAULT ''`).run();
}

// Kolom notifikasi WhatsApp (Fonnte) pada settings + nomor kuitansi pada setoran
const addCol = (table, col, ddl) => { if (!hasCol(table, col)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`).run(); };
addCol('settings', 'wa_enabled', 'INTEGER NOT NULL DEFAULT 0');
addCol('settings', 'wa_token', "TEXT DEFAULT ''");
addCol('settings', 'wa_reminder_day', 'INTEGER NOT NULL DEFAULT 25');
addCol('iuran_setoran', 'nomor_kuitansi', "TEXT DEFAULT ''");

// Langganan (penjualan aplikasi) + akun pemilik aplikasi (superadmin)
addCol('settings', 'langganan_sampai', 'TEXT'); // 'YYYY-MM-DD'; kosong = tanpa batas
addCol('settings', 'langganan_catatan', "TEXT DEFAULT ''");
addCol('users', 'is_super', 'INTEGER NOT NULL DEFAULT 0');

// Migrasi multi-RT: database single-tenant lama diubah in-place,
// seluruh data lama menjadi milik satu RT pertama (dibuat dari profil settings).
function migrateMultiRt() {
  if (hasCol('users', 'rt_id')) return; // DB baru (schema.sql) atau sudah dimigrasi
  const s = db.prepare('SELECT * FROM settings WHERE id=1').get() || {};
  const kodeRt = (String(s.nama_rt || '').match(/RT\s*[\d][\w-]*/) || ['RT 01'])[0].replace(/\s+/g, ' ');
  const kodeRw = (String(s.nama_rt || '').match(/RW\s*[\d][\w-]*/) || ['RW 03'])[0].replace(/\s+/g, ' ');

  const doMigrate = db.transaction(() => {
    const rtId = db.prepare('INSERT INTO rt (kode, ketua, sekretaris, bendahara, telp, email, alamat) VALUES (?,?,?,?,?,?,?)')
      .run(kodeRt, s.ketua_nama, s.sekretaris_nama, s.bendahara_nama, s.telp, s.email,
        [s.nama_perumahan, s.kelurahan, s.kecamatan].filter(Boolean).join(', ')).lastInsertRowid;

    for (const t of ['kk', 'iuran_type', 'kas_transaksi', 'pengumuman', 'ronda_group', 'keamanan_log', 'aset']) {
      db.prepare(`ALTER TABLE ${t} ADD COLUMN rt_id INTEGER REFERENCES rt(id)`).run();
      db.prepare(`UPDATE ${t} SET rt_id = ?`).run(rtId);
    }
    db.prepare('ALTER TABLE users ADD COLUMN rt_id INTEGER REFERENCES rt(id)').run();
    db.prepare("UPDATE users SET rt_id = ? WHERE role != 'admin'").run(rtId); // admin lama = pengurus RW (rt_id NULL)

    // ronda_jadwal lama punya UNIQUE global pada tanggal -> bangun ulang dengan UNIQUE(rt_id, tanggal)
    db.prepare(`CREATE TABLE ronda_jadwal_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tanggal TEXT NOT NULL,
      rt_id INTEGER REFERENCES rt(id),
      grup_id INTEGER REFERENCES ronda_group(id),
      petugas TEXT, pos TEXT, keterangan TEXT,
      UNIQUE (rt_id, tanggal))`).run();
    db.prepare(`INSERT INTO ronda_jadwal_new (id, tanggal, rt_id, grup_id, petugas, pos, keterangan)
      SELECT id, tanggal, ?, grup_id, petugas, pos, keterangan FROM ronda_jadwal`).run(rtId);
    db.prepare('DROP TABLE ronda_jadwal').run();
    db.prepare('ALTER TABLE ronda_jadwal_new RENAME TO ronda_jadwal').run();

    if (!hasCol('settings', 'nama_rw')) db.prepare('ALTER TABLE settings ADD COLUMN nama_rw TEXT').run();
    db.prepare(`UPDATE settings SET nama_rw = ? WHERE id = 1 AND (nama_rw IS NULL OR nama_rw = '')`).run(kodeRw);

    console.log(`Migrasi multi-RT: ${kodeRt} dibuat dari profil lama, seluruh data lama menjadi miliknya.`);
  });
  doMigrate();
}
migrateMultiRt();

module.exports = db;
