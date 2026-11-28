// Smoke test headless: login tiap role lalu GET semua rute utama.
// Jalankan: node scripts/smoke-test.js > smoke-out.txt 2>&1
const BASE = 'http://localhost:' + (process.env.PORT || 3000);

async function session(loginBody) {
  let cookie = '';
  const r = await fetch(BASE + '/login', {
    method: 'post',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(loginBody).toString(),
    redirect: 'manual'
  });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
  const sid = sc.map(c => (c || '').split(';')[0]).find(c => c && c.startsWith('connect.sid='));
  if (!sid) throw new Error('login gagal, tidak ada session cookie (status ' + r.status + ')');
  cookie = sid;
  const get = async (path) => {
    const res = await fetch(BASE + path, { headers: { cookie }, redirect: 'manual' });
    const text = await res.text();
    return { status: res.status, text, location: res.headers.get('location') };
  };
  const post = async (path, body) => {
    const res = await fetch(BASE + path, {
      method: 'post',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body || {}).toString(), redirect: 'manual'
    });
    return { status: res.status, location: res.headers.get('location') };
  };
  return { get, post, cookie };
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  -> ' + detail));
}

(async () => {
  // ---- Redirect tanpa login ----
  const anon = await fetch(BASE + '/dashboard', { redirect: 'manual' });
  check('anon /dashboard redirect ke /login', anon.status === 302 && anon.headers.get('location') === '/login', 'status ' + anon.status);

  // ---- ADMIN ----
  const admin = await session({ username: 'admin', password: 'admin123' });
  const adminPages = ['/', '/dashboard', '/kk', '/kk/tambah', '/warga', '/warga?t=q', '/mutasi', '/iuran', '/iuran/master', '/iuran/verifikasi', '/kas', '/kas/laporan', '/surat', '/ronda', '/aduan', '/aset', '/pengaturan'];
  for (const p of adminPages) {
    const r = await admin.get(p);
    if (p === '/') { check('admin / redirect ke /dashboard', r.status === 302 && r.location === '/dashboard', 'status ' + r.status + ' loc=' + r.location); continue; }
    check('admin ' + p, r.status === 200 && !r.location && !/SyntaxError|ReferenceError|Cannot|undefined%/.test(r.text.slice(0, 4000)), 'status ' + r.status + ' loc=' + r.location + ' err=' + (r.text.match(/Error[^<]{0,120}/) || [''])[0]);
  }
  const dash = await admin.get('/dashboard');
  check('admin dashboard ada statistik KK', /Total KK/.test(dash.text), 'marker tidak ditemukan');
  const kas = await admin.get('/kas');
  check('admin /kas menampilkan Buku Kas', /Buku Kas/i.test(kas.text), 'marker tidak ditemukan');

  // ---- Sweep halaman detail/export ----
  const y = new Date().getFullYear();
  for (const p of ['/iuran/export/' + y + '.csv', '/kas/laporan.csv', '/kas/cetak', '/surat/detail/1', '/surat/cetak/1', '/warga/detail/1', '/warga/tambah?kk_id=1', '/kk/tambah']) {
    const r = await admin.get(p);
    check('admin ' + p, r.status === 200, 'status ' + r.status + ' loc=' + r.location);
  }

  // ---- BENDAHARA ----
  const bq = await session({ username: 'bendahara', password: 'bendahara123' });
  for (const p of ['/dashboard', '/iuran', '/iuran/verifikasi', '/kas', '/kas/laporan']) {
    const r = await bq.get(p);
    check('bendahara ' + p, r.status === 200 && !r.location, 'status ' + r.status + ' loc=' + r.location);
  }
  const forb = await bq.get('/pengaturan');
  check('bendahara /pengaturan ditolak 403', forb.status === 403, 'status ' + forb.status);

  // ---- SEKRETARIS ----
  const sek = await session({ username: 'sekretaris', password: 'sekretaris123' });
  for (const p of ['/dashboard', '/kk', '/warga', '/mutasi', '/surat', '/ronda', '/aduan', '/aset']) {
    const r = await sek.get(p);
    check('sekretaris ' + p, r.status === 200 && !r.location, 'status ' + r.status + ' loc=' + r.location);
  }
  const kasForb = await sek.get('/kas');
  check('sekretaris /kas ditolak 403', kasForb.status === 403, 'status ' + kasForb.status);

  // ---- WARGA ----
  const wrg = await session({ username: '3213011203000011', password: 'warga123' });
  for (const p of ['/dashboard', '/iuran', '/surat', '/ronda', '/aduan', '/aset']) {
    const r = await wrg.get(p);
    check('warga ' + p, r.status === 200 && !r.location, 'status ' + r.status + ' loc=' + r.location);
  }
  const wKas = await wrg.get('/kas');
  check('warga /kas ditolak 403', wKas.status === 403, 'status ' + wKas.status);
  const wOtherKk = await wrg.get('/warga/detail/2');
  check('warga /warga KK lain ditolak/redirect', wOtherKk.status === 403 || wOtherKk.status === 302, 'status ' + wOtherKk.status);
  const wDash = await wrg.get('/dashboard');
  check('warga dashboard ada saldo kas', /Saldo Kas RT/.test(wDash.text), 'marker tidak ditemukan');
  const wAjukan = await wrg.get('/surat/ajukan');
  check('warga /surat/ajukan', wAjukan.status === 200, 'status ' + wAjukan.status);

  // ---- Alur fungsional: warga setor -> bendahara terima ----
  const db = require('./../config/db');
  const tBelum = db.prepare("SELECT t.* FROM iuran_tagihan t JOIN warga w ON w.kk_id=t.kk_id WHERE w.nik='3213011203000011' AND t.status='Belum' ORDER BY t.tahun DESC, t.bulan DESC LIMIT 1").get();
  if (tBelum) {
    const form = new URLSearchParams({ tagihan_ids: String(tBelum.id), metode: 'Transfer', catatan: 'test smoke' });
    const s = await fetch(BASE + '/iuran/setor', {
      method: 'post',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: wrg.cookie },
      body: form.toString(), redirect: 'manual'
    });
    check('warga POST /iuran/setor', s.status === 302, 'status ' + s.status);
    const set = db.prepare("SELECT * FROM iuran_setoran WHERE kk_id=? AND iuran_type_id=? AND bulan=? AND tahun=? AND status='Pending' ORDER BY id DESC LIMIT 1").get(tBelum.kk_id, tBelum.iuran_type_id, tBelum.bulan, tBelum.tahun);
    check('setoran Pending utk tagihan tsb ada', !!set, 'tidak ada baris setoran (mungkin sudah lunas/diproses)');
    if (set) {
      const v = await bq.post('/iuran/verifikasi/' + set.id + '/terima');
      check('bendahara verifikasi terima (302)', v.status === 302, 'status ' + v.status);
      const t2 = db.prepare('SELECT status FROM iuran_tagihan WHERE id=?').get(tBelum.id);
      check('tagihan jadi Lunas setelah verifikasi', t2 && t2.status === 'Lunas', JSON.stringify(t2));
      const k = db.prepare("SELECT COUNT(*) c FROM kas_transaksi WHERE keterangan LIKE '%KK%' AND tipe='masuk' AND date(created_at)=date('now','localtime')").get();
      check('kas transaksi masuk tercatat', k.c >= 1, 'c=' + k.c);
    }
  } else {
    check('setup alur setor (ada tagihan Belum)', false, 'tidak ada tagihan Belum utk KK test — bersihkan data lalu seed ulang');
  }

  const fail = results.filter(r => !r.ok).length;
  console.log('\n===== ' + (results.length - fail) + '/' + results.length + ' PASS, ' + fail + ' FAIL =====');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('SMOKE ERROR:', e); process.exit(2); });
