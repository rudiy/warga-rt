// Smoke test modul PBB (pemantauan SPPT). Jalankan bersama server yang sudah hidup:
//   PORT=3001 DB_PATH=data.smoke.sqlite node server.js
//   PORT=3001 DB_PATH=data.smoke.sqlite node scripts/smoke-pbb.js
// suites lama (smoke-test.js, smoke-rt.js) tetap menghitung case-nya sendiri.
const DB_PATH = process.env.DB_PATH || 'data.smoke.sqlite';
const BASE = `http://localhost:${process.env.PORT || 3001}`;
const Database = require('better-sqlite3');
const db = new Database(DB_PATH, { readonly: false });
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  -> ' + extra : '')); }
};

async function login(username, password) {
  const r = await fetch(BASE + '/login', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=' + encodeURIComponent(username) + '&password=' + encodeURIComponent(password),
  });
  return { status: r.status, cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}

const get = async (cookie, p) => {
  const r = await fetch(BASE + p, { headers: { cookie }, redirect: 'manual' });
  return { status: r.status, loc: r.headers.get('location') || '', body: r.status === 200 ? await r.text() : '' };
};
const post = async (cookie, p, fields) => {
  const r = await fetch(BASE + p, {
    method: 'POST', redirect: 'manual', headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields || {}).toString(),
  });
  return { status: r.status, loc: r.headers.get('location') || '' };
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const postMultipart = async (cookie, p, fields, file) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields || {})) fd.append(k, String(v));
  if (file) fd.append(file.field, new Blob([file.data], { type: file.type }), file.name);
  const r = await fetch(BASE + p, { method: 'POST', redirect: 'manual', headers: { cookie }, body: fd });
  return { status: r.status, loc: r.headers.get('location') || '' };
};

(async () => {
  const tahun = new Date().getFullYear();
  const kk = db.prepare("SELECT id, blok, nomor_kk, rt_id FROM kk WHERE status_keluarga='Aktif' ORDER BY blok LIMIT 1").get();
  if (!kk) { console.log('FAIL  ada KK aktif (seed demo)'); console.log('\n===== SMOKE-PBB ' + pass + '/' + (pass + fail) + ' PASS ====='); process.exit(1); }

  const admin = await login('admin', 'admin123');
  const bq = await login('bendahara', 'bendahara123');
  // Akun warga dari KK yang BERBEDA dengan kk di atas, supaya uji "klaim KK lain" bermakna.
  const akunWarga = db.prepare(`
    SELECT w.nik, u.kk_id FROM users u JOIN warga w ON w.kk_id = u.kk_id AND w.status_keluarga = 'Kepala Keluarga'
    WHERE u.role = 'warga' AND u.kk_id != ? LIMIT 1`).get(kk.id);
  const warga = akunWarga ? await login(akunWarga.nik, 'warga123') : { cookie: '' };

  // Skema
  ok('tabel pbb tersedia', !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pbb'").get());
  ok('tabel kas_transaksi tidak berubah strukturnya',
    db.prepare("SELECT sql FROM sqlite_master WHERE name='kas_transaksi'").get().sql.includes('tipe'), '');

  // Halaman
  const h1 = await get(admin.cookie, '/pbb');
  ok('admin /pbb 200', h1.status === 200 && /Pemantauan PBB/.test(h1.body), 'status ' + h1.status);
  const h2 = await get(bq.cookie, '/pbb/impor');
  ok('bendahara /pbb/impor 200', h2.status === 200 && /Impor Daftar SPPT/.test(h2.body), 'status ' + h2.status);
  const h3 = await get(warga.cookie, '/pbb');
  ok('warga /pbb 200 (halaman miliknya)', h3.status === 200 && /PBB Keluarga Saya/.test(h3.body), 'status ' + h3.status);
  const h4 = await get(admin.cookie, '/pbb/impor/template');
  ok('template impor CSV terunduh', h4.status === 200 && /nop/.test(h4.body), 'status ' + h4.status);

  // CRUD
  await post(admin.cookie, '/pbb/tambah', { kk_id: kk.id, tahun, nop: '999900000000000001', wajib_pajak: 'Warga Uji PBB', nominal: '185.000', status: 'Belum' });
  const row = db.prepare('SELECT * FROM pbb WHERE kk_id=? AND tahun=? AND nop=?').get(kk.id, tahun, '999900000000000001');
  ok('tambah SPPT tersimpan', !!row, 'tidak ada baris');
  ok('nominal "185.000" jadi 185000', !!row && row.nominal === 185000, row && String(row.nominal));

  const kasSebelum = db.prepare('SELECT COUNT(*) c FROM kas_transaksi').get().c;
  const iuranSebelum = db.prepare('SELECT COUNT(*) c FROM iuran_tagihan').get().c;
  await post(admin.cookie, '/pbb/status/' + row.id, { status: 'Lunas', tanggal_bayar: tahun + '-08-14' });
  const lunas = db.prepare('SELECT * FROM pbb WHERE id=?').get(row.id);
  ok('tandai lunas berhasil', lunas.status === 'Lunas' && !!lunas.tanggal_bayar, JSON.stringify(lunas.status));
  ok('PBB tidak menambah kas RT', db.prepare('SELECT COUNT(*) c FROM kas_transaksi').get().c === kasSebelum, 'kas berubah');
  ok('PBB tidak menyentuh tabel iuran', db.prepare('SELECT COUNT(*) c FROM iuran_tagihan').get().c === iuranSebelum, 'iuran berubah');

  // Klaim warga -> verifikasi bendahara
  await post(admin.cookie, '/pbb/status/' + row.id, { status: 'Belum' });
  const kkWarga = akunWarga ? akunWarga.kk_id : kk.id;
  let utkWarga = db.prepare("SELECT * FROM pbb WHERE kk_id=? AND status='Belum'").get(kkWarga);
  if (!utkWarga) {
    await post(admin.cookie, '/pbb/tambah', { kk_id: kkWarga, tahun, nop: '999900000000000002', nominal: '212500', status: 'Belum' });
    utkWarga = db.prepare("SELECT * FROM pbb WHERE kk_id=? AND nop=?").get(kkWarga, '999900000000000002');
  }
  const kl = await postMultipart(warga.cookie, '/pbb/konfirmasi', { id: utkWarga.id, catatan: 'bayar via Tokopedia' },
    { field: 'bukti', name: 'struk.png', type: 'image/png', data: PNG });
  const diajukan = db.prepare('SELECT * FROM pbb WHERE id=?').get(utkWarga.id);
  ok('warga lapor sudah bayar (Diajukan)', kl.status === 302 && diajukan.konfirmasi === 'Diajukan', 'status ' + kl.status + ' konf=' + diajukan.konfirmasi);
  ok('bukti warga tersimpan di folder upload organisasi',
    !!diajukan.konfirmasi_bukti && fs.existsSync(path.join(__dirname, '..', 'public', diajukan.konfirmasi_bukti.replace(/^\//, ''))), diajukan.konfirmasi_bukti);
  await post(bq.cookie, '/pbb/terima/' + utkWarga.id, {});
  const final = db.prepare('SELECT * FROM pbb WHERE id=?').get(utkWarga.id);
  ok('bendahara menerima klaim -> Lunas', final.status === 'Lunas' && final.konfirmasi === 'Diterima' && !!final.verifikasi_oleh, JSON.stringify({ s: final.status, k: final.konfirmasi }));
  ok('verifikasi klaim tetap tidak menyentuh kas', db.prepare('SELECT COUNT(*) c FROM kas_transaksi').get().c === kasSebelum, 'kas berubah');

  // Batas akses
  const sek = await login('sekretaris', 'sekretaris123');
  const forb = await get(sek.cookie, '/pbb');
  ok('sekretaris /pbb -> 403', forb.status === 403, 'status ' + forb.status);
  const wOther = await postMultipart(warga.cookie, '/pbb/konfirmasi', { id: row.id }, { field: 'bukti', name: 'x.png', type: 'image/png', data: PNG });
  ok('warga tidak bisa mengklaim PBB KK lain',
    wOther.status === 302 && db.prepare('SELECT konfirmasi FROM pbb WHERE id=?').get(row.id).konfirmasi !== 'Diajukan', 'bocor');

  // Pengingat WA (tanpa token harus aman) dan export
  const pg = await post(admin.cookie, '/pbb/pengingat', { tahun });
  ok('pengingat WA tanpa token tetap 302 (tidak error)', pg.status === 302, 'status ' + pg.status);
  const ex = await get(admin.cookie, '/pbb/export/' + tahun + '.csv');
  ok('export CSV memuat NOP uji', ex.status === 200 && ex.body.includes('999900000000000001'), 'status ' + ex.status);

  // Bersihkan data uji
  db.prepare('DELETE FROM pbb WHERE nop IN (?, ?)').run('999900000000000001', '999900000000000002');

  console.log('\n===== SMOKE-PBB ' + pass + '/' + (pass + fail) + ' PASS, ' + fail + ' FAIL =====');
  db.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR smoke-pbb:', e.message); process.exit(1); });
