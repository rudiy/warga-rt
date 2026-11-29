// Backup database aman (pakai API .backup — tidak korup walau ada transaksi berjalan).
// Jalankan manual:  npm run backup
// Cron harian (server): 0 2 * * * cd /home/USER/aplikasi-warga && node scripts/backup.js >> backup/backup.log 2>&1
const path = require('path');
const fs = require('fs');
const db = require('../config/db'); // menghormati DB_PATH / .env

const RETENSI = 14;
const dir = path.join(__dirname, '..', 'backup');
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

const d = new Date();
const pad = (x) => String(x).padStart(2, '0');
const file = path.join(dir, `warga-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.sqlite`);

db.backup(file)
  .then(() => {
    const size = fs.statSync(file).size;
    console.log(`Backup OK: ${path.basename(file)} (${(size / 1024).toFixed(0)} KB)`);
    // pangkas -> simpan RETENSI terbaru
    const semua = fs.readdirSync(dir)
      .filter((f) => /^warga-\d{4}-\d{2}-\d{2}-\d{4}\.sqlite(\.|-)/.test(f) && f.endsWith('.sqlite'))
      .sort();
    const buang = semua.slice(0, Math.max(0, semua.length - RETENSI));
    for (const f of buang) {
      for (const suf of ['', '-wal', '-shm']) {
        const p = path.join(dir, f + suf);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
      console.log('Backup lama dihapus:', f);
    }
    process.exit(0);
  })
  .catch((e) => {
    console.error('Backup GAGAL:', e.message);
    process.exit(1);
  });
