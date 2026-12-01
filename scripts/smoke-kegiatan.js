// Smoke test kolom "Kegiatan" di panel superadmin (siapa pelanggan yang benar-benar aktif).
// Jalankan: PORT=3001 DB_PATH=data.smoke.sqlite node server.js
//           PORT=3001 DB_PATH=data.smoke.sqlite node scripts/smoke-kegiatan.js
const DB_PATH = process.env.DB_PATH || 'data.smoke.sqlite';
const BASE = `http://localhost:${process.env.PORT || 3001}`;
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const db = new Database(DB_PATH);

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  -> ' + extra : '')); }
};

// 1) sama seperti controller: hanya tabel yang barisnya ditulis manusia/pengurus
const SUMBER = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'superadminController.js'), 'utf8');
const NAMA_TABEL = [...(SUMBER.match(/const KEGIATAN_TABEL = \[([\s\S]*?)\];/) || ['', ''])[1]
  .matchAll(/\['([a-z_]+)',/g)].map((m) => m[1]);

const akunUji = 'smoke-super-' + Date.now();
const sandiUji = 'smoke' + Date.now();

async function masuk(username, password) {
  const r = await fetch(BASE + '/login', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=' + encodeURIComponent(username) + '&password=' + encodeURIComponent(password),
  });
  return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
const ambil = async (cookie, url) => {
  const r = await fetch(BASE + url, { headers: { cookie }, redirect: 'manual' });
  return { status: r.status, body: r.status === 200 ? await r.text() : '' };
};

(async () => {
  try {
    db.prepare('INSERT INTO users (nama, username, password_hash, role, rt_id, is_super) VALUES (?,?,?,?,NULL,1)')
      .run('Smoke Kegiatan', akunUji, bcrypt.hashSync(sandiUji, 10), 'admin');
    const cookie = await masuk(akunUji, sandiUji);
    ok('login akun super sementara', cookie.includes('connect.sid'));

    const halaman = await ambil(cookie, '/superadmin');
    ok('GET /superadmin -> 200', halaman.status === 200, String(halaman.status));
    ok('kolom Kegiatan tampil', /<th>Kegiatan<\/th>/.test(halaman.body));

    // 2) tidak boleh ada tabel tanpa created_at (dulu iuran_tagihan, bikin panel 500)
    const kolom = (t) => db.prepare('SELECT name FROM pragma_table_info(?)').all(t).map((c) => c.name);
    const tanpaWaktu = NAMA_TABEL.filter((t) => !db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t) || !kolom(t).includes('created_at'));
    ok(NAMA_TABEL.length + ' tabel kegiatan punya created_at', NAMA_TABEL.length >= 5 && !tanpaWaktu.length, tanpaWaktu.join(','));

    // 3) ringkasan harus cocok dengan badge di sel Kegiatan
    const m = halaman.body.match(/(\d+) dari (\d+) pelanggan/);
    const nTotalOrg = db.prepare('SELECT COUNT(*) c FROM organisasi').get().c;
    ok('ringkasan "N dari M pelanggan"', !!m && Number(m[2]) === nTotalOrg, m ? m[0] + ' vs org=' + nTotalOrg : 'tidak ada ringkasan');
    const sel = (halaman.body.match(/<td style="min-width:8rem">[\s\S]*?<\/td>/g) || []);
    const hijau = sel.filter((s) => /text-bg-success/.test(s)).length;
    ok('badge hijau sebanding ringkasan', !!m && sel.length === nTotalOrg && hijau === Number(m[1]), 'sel=' + sel.length + ' hijau=' + hijau + ' ringkasan=' + (m || ['?'])[1]);

    // 4) filter hanya menampilkan yang sesuai
    const aktif = await ambil(cookie, '/superadmin?kegiatan=aktif');
    const sepi = await ambil(cookie, '/superadmin?kegiatan=sepi');
    const baris = (b) => (b.match(/data-bs-target="#edit-/g) || []).length;
    const isiTabel = (b) => { const i = b.indexOf('<tbody>'), j = b.indexOf('</tbody>'); return i >= 0 && j > i ? b.slice(i, j) : b; };
    ok('filter kegiatan=aktif sesuai jumlah hijau', aktif.status === 200 && baris(isiTabel(aktif.body)) === hijau, 'baris=' + baris(isiTabel(aktif.body)) + ' hijau=' + hijau);
    ok('filter kegiatan=sepi sisanya', sepi.status === 200 && baris(isiTabel(sepi.body)) === nTotalOrg - hijau, 'baris=' + baris(isiTabel(sepi.body)) + ' dari ' + (nTotalOrg - hijau));
    ok('filter buruk diabaikan', (await ambil(cookie, '/superadmin?kegiatan=sampah')).status === 200);

    // 5) modal hapus ikut menyebut kegiatan terakhir (memperjelas sebelum menghapus).
    //    Modal hanya dirender utk pelanggan non-master, jadi di DB satu lingkungan
    //    cukup dipastikan barisnya memang ada di view-nya.
    const nNonMaster = db.prepare("SELECT COUNT(*) c FROM organisasi WHERE db<>'master'").get().c;
    const diView = /Kegiatan terakhir<\/td>/.test(fs.readFileSync(path.join(__dirname, '..', 'views', 'superadmin', 'index.ejs'), 'utf8'));
    ok('modal hapus menyebut Kegiatan terakhir', nNonMaster ? /Kegiatan terakhir<\/td>/.test(halaman.body) : diView, 'non-master=' + nNonMaster + ' view=' + diView);
    ok('tidak ada error render', !/SyntaxError|ReferenceError|Cannot read|is not defined/.test(halaman.body),
      (halaman.body.match(/Error[^<]{0,160}/) || [''])[0]);
  } finally {
    db.prepare('DELETE FROM users WHERE username=?').run(akunUji);
    db.close();
  }
  console.log('\n===== SMOKE-KEGIATAN ' + pass + '/' + (pass + fail) + ' PASS, ' + fail + ' FAIL =====');
  process.exit(fail ? 1 : 0);
})().catch((e) => { try { db.prepare('DELETE FROM users WHERE username=?').run(akunUji); } catch (x) {} console.error('SMOKE ERROR:', e); process.exit(2); });
