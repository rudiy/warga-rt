require('../utils/env');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { AsyncLocalStorage } = require('node:async_hooks');

const ROOT = path.join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data.sqlite');
const ORG_DIR = path.dirname(DB_PATH) === ROOT ? path.join(ROOT, 'orgs') : path.join(path.dirname(DB_PATH), 'orgs');
const schema = fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8');

// ===== Database MASTER: berisi tabel organisasi (daftar pelanggan) +
// data organisasi pertama (warisan single-tenant, db='master') =====
const master = new Database(DB_PATH);
master.pragma('journal_mode = WAL');
master.pragma('foreign_keys = ON');
master.exec(schema);

// Pastikan baris settings ada
if (master.prepare('SELECT COUNT(*) AS c FROM settings').get().c === 0) {
  master.prepare('INSERT INTO settings (id) VALUES (1)').run();
}

function hasCol(db, table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}
const addCol = (db, table, col, ddl) => { if (!hasCol(db, table, col)) db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`).run(); };

// Kolom tanda tangan & stempel per RT (tambah in-place pada DB yang sudah ada)
for (const col of ['ttd_url', 'stempel_url']) addCol(master, 'rt', col, "TEXT DEFAULT ''");

// Kolom notifikasi WhatsApp (Fonnte) + nomor kuitansi + langganan legacy + superadmin
addCol(master, 'settings', 'wa_enabled', 'INTEGER NOT NULL DEFAULT 0');
addCol(master, 'settings', 'wa_token', "TEXT DEFAULT ''");
addCol(master, 'settings', 'wa_reminder_day', 'INTEGER NOT NULL DEFAULT 25');
addCol(master, 'settings', 'langganan_sampai', 'TEXT');
addCol(master, 'settings', 'langganan_catatan', "TEXT DEFAULT ''");
addCol(master, 'iuran_setoran', 'nomor_kuitansi', "TEXT DEFAULT ''");
addCol(master, 'users', 'is_super', 'INTEGER NOT NULL DEFAULT 0');

// Migrasi multi-RT: database single-tenant lama diubah in-place,
// seluruh data lama menjadi milik satu RT pertama (dibuat dari profil settings).
function migrateMultiRt(db) {
  if (hasCol(db, 'users', 'rt_id')) return; // DB baru (schema.sql) atau sudah dimigrasi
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

    if (!hasCol(db, 'settings', 'nama_rw')) db.prepare('ALTER TABLE settings ADD COLUMN nama_rw TEXT').run();
    db.prepare(`UPDATE settings SET nama_rw = ? WHERE id = 1 AND (nama_rw IS NULL OR nama_rw = '')`).run(kodeRw);

    console.log(`Migrasi multi-RT: ${kodeRt} dibuat dari profil lama, seluruh data lama menjadi miliknya.`);
  });
  doMigrate();
}
migrateMultiRt(master);

function slugOrg(nama, fallback) {
  const s = String(nama || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  return s || fallback;
}

// Bootstrap: organisasi pertama (data warisan di master) terdaftar sebagai id=1, db='master'
if (master.prepare('SELECT COUNT(*) AS c FROM organisasi').get().c === 0) {
  const s = master.prepare('SELECT nama_rw FROM settings WHERE id=1').get() || {};
  master.prepare("INSERT INTO organisasi (id, nama, kode, db, created_at) VALUES (1,?,?, 'master', datetime('now','localtime'))")
    .run(s.nama_rw || 'RW 01', slugOrg(s.nama_rw, 'rw01'));
  console.log('Organisasi pertama (data master) terdaftar sebagai id=1.');
}

// ===== Konteks request: database aktif dipilih perAsyncLocalStorage =====
const als = new AsyncLocalStorage();
function currentDb() {
  const s = als.getStore();
  return (s && s.db) || master;
}

// Proksi transparan: `require('../config/db').prepare(...)` selalu berjalan
// di database organisasi dari request yang sedang aktif (master jika tanpa konteks).
const db = new Proxy({}, {
  get(_t, prop) {
    if (prop === 'master') return master;
    if (prop === 'als') return als;
    if (prop === 'DB_PATH') return DB_PATH;
    if (prop === 'ORG_DIR') return ORG_DIR;
    if (prop === 'schemaSql') return schema;
    if (prop === 'currentDb') return currentDb;
    if (prop === Symbol.toPrimitive || prop === 'then' || prop === 'inspect' || prop === Symbol.toStringTag) return undefined;
    const cur = currentDb();
    const v = cur[prop];
    return typeof v === 'function' ? v.bind(cur) : v;
  },
  set(_t, prop, val) { currentDb()[prop] = val; return true; },
});

module.exports = db;
