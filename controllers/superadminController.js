const db = require('../config/db');
const H = require('../utils/helpers');

function flashBack(res, msg, to) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect(to);
}

function tambahBulan(dariIso, n) {
  const d = new Date((dariIso || H.today()) + 'T00:00:00');
  const hari = d.getDate();
  d.setMonth(d.getMonth() + n);
  if (d.getDate() < hari) d.setDate(0); // 31 Jan + 1 bln -> 28/29 Feb
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// GET /superadmin — panel langganan & info instancia
exports.getIndex = (req, res) => {
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get() || {};
  const jumlah = (t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
  res.render('superadmin/index', {
    title: 'Panel Pemilik Aplikasi',
    settings,
    st: H.langgananStatus(),
    stats: {
      rt: db.prepare('SELECT COUNT(*) AS c FROM rt WHERE aktif=1').get().c,
      kk: jumlah('kk'),
      warga: jumlah('warga'),
      users: db.prepare("SELECT COUNT(*) AS c FROM users WHERE aktif=1").get().c,
    },
  });
};

// POST /superadmin/simpan — tetapkan tanggal berakhir (kosong = tanpa batas) + catatan
exports.postSimpan = (req, res) => {
  let tanggal = String(req.body.langganan_sampai || '').trim();
  if (tanggal && !/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) {
    return flashBack(res, 'Format tanggal tidak valid (YYYY-MM-DD).', '/superadmin');
  }
  const catatan = String(req.body.langganan_catatan || '').trim().slice(0, 300);
  db.prepare('UPDATE settings SET langganan_sampai = ?, langganan_catatan = ? WHERE id=1').run(tanggal || null, catatan);
  return flashBack(res, tanggal ? `Langganan aktif sampai ${H.fmtDate(tanggal)}.` : 'Batas langganan dihapus — akses tanpa batas.', '/superadmin');
};

// POST /superadmin/perpanjang — perpanjang N bulan dari tanggal berakhir saat ini
exports.postPerpanjang = (req, res) => {
  const n = parseInt(req.body.bulan, 10);
  if (![1, 3, 6, 12].includes(n)) return flashBack(res, 'Perpanjangan tidak dikenal.', '/superadmin');
  const st = H.langgananStatus();
  const basis = st.tanpaBatas || !st.sampai || st.sampai < H.today() ? H.today() : st.sampai;
  const baru = tambahBulan(basis, n);
  db.prepare('UPDATE settings SET langganan_sampai = ? WHERE id=1').run(baru);
  return flashBack(res, `Masa aktif diperpanjang ${n} bulan — sekarang sampai ${H.fmtDate(baru)}.`, '/superadmin');
};
