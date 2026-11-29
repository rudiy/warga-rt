// Backup database aman (pakai API .backup — tidak korup walau ada transaksi berjalan).
// Multi-tenant: master + seluruh basis data pelanggan (orgs/*.sqlite) di-backup tiap jam.
// Jalankan manual:  npm run backup
// Cron harian (server): 0 2 * * * cd /home/USER/aplikasi-warga && node scripts/backup.js >> backup/backup.log 2>&1
const path = require('path');
const fs = require('fs');
const db = require('../config/db'); // menghormati DB_PATH / .env
const tenant = require('../utils/tenant');

const RETENSI = 14; // per basis data
const dir = path.join(__dirname, '..', 'backup');
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

const d = new Date();
const pad = (x) => String(x).padStart(2, '0');
const cap = `warga-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;

const target = [];
for (const o of tenant.orgList(false)) {
  const database = tenant.dbForOrg(o.id);
  if (database) target.push({ label: o.db === 'master' ? 'master' : 'org' + o.id, nama: o.nama, database });
}

(async () => {
  let gagal = 0;
  for (const t of target) {
    const file = path.join(dir, `${cap}-${t.label}.sqlite`);
    try {
      await t.database.backup(file);
      console.log(`Backup OK: ${path.basename(file)} (${(fs.statSync(file).size / 1024).toFixed(0)} KB) — ${t.nama}`);
    } catch (e) {
      gagal++;
      console.error(`Backup GAGAL (${t.nama}):`, e.message);
    }
  }
  // pangkas -> simpan RETENSI terbaru per basis data
  for (const t of target) {
    const pola = new RegExp('^warga-\\d{4}-\\d{2}-\\d{2}-\\d{4}-' + t.label + '\\.sqlite$');
    const semua = fs.readdirSync(dir).filter((f) => pola.test(f)).sort();
    for (const f of semua.slice(0, Math.max(0, semua.length - RETENSI))) {
      for (const suf of ['', '-wal', '-shm']) {
        const p = path.join(dir, f + suf);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
      console.log('Backup lama dihapus:', f);
    }
  }
  process.exit(gagal ? 1 : 0);
})();
