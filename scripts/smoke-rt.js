// Smoke test skenario multi-RT: isolasi antar-RT, tampilan gabungan RW, kas per RT,
// kop surat per RT, ronda per RT, pengumuman RW-wide, dan halaman Daftar RT.
const DB_PATH = process.env.DB_PATH || 'data.smoke.sqlite';
const BASE = `http://localhost:${process.env.PORT || 3001}`;
const Database = require('better-sqlite3');
const db = new Database(DB_PATH, { readonly: false });

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  -> ' + extra : '')); }
};

async function login(username, password) {
  const r = await fetch(BASE + '/login', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=' + encodeURIComponent(username) + '&password=' + encodeURIComponent(password)
  });
  const setc = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  return { status: r.status, cookie: setc };
}

async function get(cookie, path) {
  const r = await fetch(BASE + path, { headers: { cookie }, redirect: 'manual' });
  const body = r.status === 200 ? await r.text() : '';
  return { status: r.status, loc: r.headers.get('location') || '', body };
}

async function post(cookie, path, fields) {
  const r = await fetch(BASE + path, {
    method: 'POST', redirect: 'manual', headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString()
  });
  return { status: r.status, loc: r.headers.get('location') || '' };
}

(async () => {
  const S = {};
  for (const [k, [u, p]] of Object.entries({
    admin: ['admin', 'admin123'], rt05: ['bendahara', 'bendahara123'],
    sekt05: ['sekretaris', 'sekretaris123'],
    rt06: ['bendahara06', 'bendahara123'], ketua06: ['rt06', 'admin123']
  })) S[k] = (await login(u, p)).cookie;

  ok('login 4 akun (admin RW, bendahara 05/06, ketua RT06)', S.admin.includes('connect.sid') && S.rt05.includes('connect.sid') && S.rt06.includes('connect.sid') && S.ketua06.includes('connect.sid'));

  // --- 1. Isolasi daftar KK & matriks iuran ---
  const kk05 = await get(S.sekt05, '/kk');
  ok('sekretaris RT05: /kk 200 tanpa KK RT06', kk05.status === 200 && !/C-01/.test(kk05.body) && /A-01/.test(kk05.body), kk05.status);
  const m06 = await get(S.rt06, '/iuran');
  ok('bendahara RT06: matriks hanya KK RT06', m06.status === 200 && /B-02/.test(m06.body) && !/A-01/.test(m06.body));
  const mAdm = await get(S.admin, '/iuran');
  ok('admin RW gabungan: matriks semua KK + badge RT', /A-01/.test(mAdm.body) && /C-01/.test(mAdm.body) && /RT 06/.test(mAdm.body));

  // --- 2. Kas per RT: verifikasi silang tidak boleh ---
  const tag05 = db.prepare(`SELECT s.id set_id FROM iuran_setoran s JOIN kk k ON k.id=s.kk_id WHERE k.rt_id=1 AND s.status='Pending' LIMIT 1`).get();
  const tag06 = db.prepare(`SELECT s.id set_id FROM iuran_setoran s JOIN kk k ON k.id=s.kk_id WHERE k.rt_id=2 AND s.status='Pending' LIMIT 1`).get();
  if (tag06) {
    const before = db.prepare('SELECT status FROM iuran_setoran WHERE id=?').get(tag06.set_id).status;
    const r = await post(S.rt05, '/iuran/verifikasi/' + tag06.set_id + '/terima', {});
    const after = db.prepare('SELECT status FROM iuran_setoran WHERE id=?').get(tag06.set_id).status;
    ok('bendahara RT05 terima setoran RT06 -> ditolak', (r.status === 403 || r.status === 302) && after === before, r.status + '/' + after);
  } else ok('bendahara RT05 terima setoran RT06 -> ditolak', false, 'tidak ada setoran pending RT06 (seed?)');

  const kas05 = await get(S.rt05, '/kas');
  const kas06 = await get(S.rt06, '/kas');
  ok('bendahara RT06 /kas tanpa badge kolom RT & saldo sendiri', kas06.status === 200 && !/RT 05/.test(kas06.body));

  // --- 3. Generator tagihan hanya KK sendiri (bulan/tahun suretis masa depan) ---
  const th = new Date().getFullYear() + 5;
  db.prepare('DELETE FROM iuran_tagihan WHERE tahun=?').run(th);
  const genBefore = db.prepare('SELECT COUNT(*) c FROM iuran_tagihan t JOIN kk k ON k.id=t.kk_id WHERE k.rt_id=1').get().c;
  await post(S.rt05, '/iuran/generate', { bulan: 12, tahun: th });
  const genAfter = db.prepare('SELECT COUNT(*) c FROM iuran_tagihan t JOIN kk k ON k.id=t.kk_id WHERE k.rt_id=1').get().c;
  const gen06 = db.prepare(`SELECT COUNT(*) c FROM iuran_tagihan t JOIN kk k ON k.id=t.kk_id WHERE k.rt_id=2 AND t.bulan=12 AND t.tahun=${th}`).get().c;
  ok('generate RT05 Des-2027 hanya menambah tagihan RT05', genAfter > genBefore && gen06 === 0, `+${genAfter - genBefore} rt06@2027=${gen06}`);

  // --- 4. Filter RT untuk admin RW ---
  await get(S.admin, '/rt/pilih/2');
  const kkF = await get(S.admin, '/kk');
  ok('admin filter RT06: /kk hanya RT06', /B-02/.test(kkF.body) && !/A-01/.test(kkF.body));
  await get(S.admin, '/rt/pilih/all');
  const kkAll = await get(S.admin, '/kk');
  ok('admin kembali gabungan: /kk semua RT', /A-01/.test(kkAll.body) && /C-01/.test(kkAll.body));

  // --- 5. Surat: kop & nomor per RT (reset surat RT06 ke Diajukan bila run sebelumnya sudah menyetujui) ---
  db.prepare(`UPDATE surat_pengajuan SET status='Diajukan', nomor_surat=NULL WHERE id=(SELECT sp.id FROM surat_pengajuan sp JOIN kk k ON k.id=sp.kk_id WHERE k.rt_id=2 ORDER BY sp.id LIMIT 1)`).run();
  const sr06 = db.prepare(`SELECT sp.id FROM surat_pengajuan sp JOIN kk k ON k.id=sp.kk_id WHERE k.rt_id=2 AND sp.status='Diajukan' LIMIT 1`).get();
  if (sr06) {
    await post(S.ketua06, '/surat/status/' + sr06.id, { status: 'Disetujui' });
    const srow = db.prepare('SELECT nomor_surat FROM surat_pengajuan WHERE id=?').get(sr06.id);
    ok('approve surat RT06 pakai nomor berkode RT06', srow && srow.nomor_surat && /RT06/.test(srow.nomor_surat), srow && srow.nomor_surat);
    const cetak = await get(S.ketua06, '/surat/cetak/' + sr06.id);
    ok('cetak kop surat RT06 menyebut RT 06', cetak.status === 200 && /RT 06/.test(cetak.body) && !/RT 05/.test(cetak.body));
    const cetakAs5 = await get(S.rt05, '/surat/cetak/' + sr06.id);
    ok('sekretaris/bendahara RT05 cetak surat RT06 -> 403', cetakAs5.status === 403, cetakAs5.status);
  } else ok('approve surat RT06 pakai nomor berkode RT06', false, 'tidak ada surat pending RT06');

  // --- 6. Ronda per RT ---
  const rd05 = await get(S.rt05, '/ronda');
  const rd06 = await get(S.rt06, '/ronda');
  const g05 = db.prepare("SELECT nama FROM ronda_group WHERE rt_id=1").all().map(r => r.nama);
  const g06 = db.prepare("SELECT nama FROM ronda_group WHERE rt_id=2").all().map(r => r.nama);
  const leak05 = g06.some(n => rd05.body.includes(n)), leak06 = g05.some(n => rd06.body.includes(n));
  ok('jadwal/grup ronda terisolasi antar RT', !leak05 && !leak06, leak05 ? 'RT06 grup tampil di RT05' : leak06 ? 'RT05 grup tampil di RT06' : '');

  // --- 7. Pengumuman: RW-wide terlihat semua, per-RT terisolasi ---
  const p05 = await get(S.rt05, '/aduan?tab=pengumuman');
  ok('RT05 lihat pengumuman RW-wide', p05.status === 200 && /Posko Kebersihan/.test(p05.body));
  ok('RT05 tidak lihat agenda khusus RT06', !/Posyandu Balita &amp; Lansia RT 06/.test(p05.body));
  const p06 = await get(S.rt06, '/aduan?tab=pengumuman');
  ok('RT06 lihat agenda RT06 + RW-wide', /Posyandu Balita &amp; Lansia RT 06/.test(p06.body) && /Posko Kebersihan/.test(p06.body));

  // --- 8. Aset terisolasi ---
  const as05 = await get(S.rt05, '/aset');
  ok('RT05 /aset tanpa sound system RT06', /Tenda hajatan/.test(as05.body) && !/Sound system/.test(as05.body));

  // --- 9. Halaman Daftar RT ---
  const rtadm = await get(S.admin, '/rt-admin');
  ok('admin RW buka /rt-admin ada RT 05 & RT 06', rtadm.status === 200 && /RT 05/.test(rtadm.body) && /RT 06/.test(rtadm.body));
  const rtadmForbiden = await get(S.rt05, '/rt-admin');
  ok('bendahara RT05 akses /rt-admin -> 403', rtadmForbiden.status === 403, rtadmForbiden.status);
  db.prepare("DELETE FROM rt WHERE kode='RT 07'").run(); // residu run sebelumnya
  const tambah = await post(S.admin, '/rt-admin/tambah', { kode: 'RT 07', ketua: 'Uji Coba', aktif: '1' });
  const rt07 = db.prepare("SELECT id FROM rt WHERE kode='RT 07'").get();
  ok('admin tambah RT 07', tambah.status === 302 && !!rt07);
  if (rt07) await post(S.admin, '/rt-admin/aktifkan/' + rt07.id, {});
  const nonaktif = db.prepare("SELECT aktif FROM rt WHERE kode='RT 07'").get();
  ok('admin nonaktifkan RT 07', nonaktif && nonaktif.aktif === 0);
  const rtlistAfter = await get(S.admin, '/rt-admin');
  ok('RT nonaktif masih tampil di daftar ( dgn status Nonaktif)', /RT 07/.test(rtlistAfter.body) && /Nonaktif/.test(rtlistAfter.body));

  // --- 10. user RT-level tidak bisa buat user lintas RT ---
  const beforeU = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  await post(S.rt05, '/pengaturan/users/tambah', { nama: 'Uji Lintas', username: 'ujilintas', password: 'rahasia123', role: 'bendahara', rt_id: 2 });
  const lintas = db.prepare("SELECT rt_id FROM users WHERE username='ujilintas'").get();
  ok('admin RT05 buat user dengan rt_id=2 -> ditolak/dipaksa RT sendiri', !lintas || lintas.rt_id === 1, JSON.stringify(lintas));
  ok('jumlah user tidak bertambah liar', db.prepare('SELECT COUNT(*) c FROM users').get().c <= beforeU + 1);

  console.log('\n===== SMOKE-RT ' + pass + '/' + (pass + fail) + ' PASS, ' + fail + ' FAIL =====');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
