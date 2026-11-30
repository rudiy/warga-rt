const db = require('../config/db');
const H = require('../utils/helpers');
const tenant = require('../utils/tenant');

// Pengingat H-7 masa langganan: hanya untuk pengurus tingkat RW (dan superadmin
// yang sedang masuk ke lingkungan pelanggan). Warga & pengurus RT tidak menagih.
function pengingatLangganan(req, u) {
  if (u.role !== 'admin' || u.rt_id) return null;
  const st = tenant.langgananStatus(req.orgId == null ? 1 : req.orgId);
  if (!st.aktif || st.tanpaBatas || !st.sampai || st.sisa > 7) return null;
  return { sisa: st.sisa, sampai: st.sampai, nama: (st.org && st.org.nama) || '', mendesak: st.sisa <= 2 };
}

exports.dashboard = (req, res) => {
  const u = req.session.user;
  const now = new Date();
  const tahun = now.getFullYear();

  // Scope RT: pengurus RW = filter pilihan / semua; pengurus RT = RT sendiri; warga = RT dari KK-nya
  let rtId = H.scopeRt(req);
  if (u.role === 'warga') {
    rtId = (db.prepare('SELECT rt_id FROM kk WHERE id = ?').get(u.kk_id) || {}).rt_id || null;
  }
  const rt = rtId ? db.prepare('SELECT * FROM rt WHERE id = ?').get(rtId) : null;
  const rtBind = [rtId, rtId];

  const wargaAll = db.prepare(`
    SELECT w.tanggal_lahir, w.jenis_kelamin FROM warga w JOIN kk k ON k.id = w.kk_id
    WHERE k.status_keluarga = 'Aktif' AND (? IS NULL OR k.rt_id = ?)`).all(...rtBind);
  const totalKK = db.prepare("SELECT COUNT(*) c FROM kk WHERE status_keluarga='Aktif' AND (? IS NULL OR rt_id = ?)").get(...rtBind).c;
  const ref = new Date();
  let laki = 0, perempuan = 0, balita = 0, lansia = 0;
  for (const w of wargaAll) {
    if (w.jenis_kelamin === 'L') laki++; else perempuan++;
    if (w.tanggal_lahir) {
      const age = (ref - new Date(w.tanggal_lahir)) / (365.25 * 24 * 3600 * 1000);
      if (age < 5) balita++;
      if (age >= 60) lansia++;
    }
  }
  const kasF = `(? IS NULL OR rt_id = ?)`;
  const masuk = db.prepare(`SELECT COALESCE(SUM(jumlah),0) s FROM kas_transaksi WHERE tipe='masuk' AND ${kasF}`).get(...rtBind).s;
  const keluar = db.prepare(`SELECT COALESCE(SUM(jumlah),0) s FROM kas_transaksi WHERE tipe='keluar' AND ${kasF}`).get(...rtBind).s;

  const stats = { totalKK, totalJiwa: wargaAll.length, laki, perempuan, balita, lansia, saldo: masuk - keluar, masuk, keluar };

  // Grafik arus kas 12 bulan
  const kasRows = db.prepare(`
    SELECT strftime('%m', tanggal) m, tipe, SUM(jumlah) s FROM kas_transaksi
    WHERE strftime('%Y', tanggal) = ? AND ${kasF} GROUP BY m, tipe`).all(String(tahun), ...rtBind);
  const chart = { labels: [], masuk: [], keluar: [] };
  const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'];
  for (let i = 1; i <= 12; i++) {
    const mm = String(i).padStart(2, '0');
    chart.labels.push(BULAN[i - 1]);
    chart.masuk.push(kasRows.find(r => r.m === mm && r.tipe === 'masuk')?.s || 0);
    chart.keluar.push(kasRows.find(r => r.m === mm && r.tipe === 'keluar')?.s || 0);
  }

  const tonight = db.prepare(`
    SELECT r.*, g.nama grup FROM ronda_jadwal r
    LEFT JOIN ronda_group g ON g.id = r.grup_id
    WHERE r.tanggal = ? AND ${kasF.replace('rt_id', 'r.rt_id')}`).get(
    `${tahun}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`, ...rtBind
  ) || null;
  const upcomingAgenda = db.prepare(`
    SELECT * FROM pengumuman
    WHERE tipe = 'Agenda' AND tanggal_acara IS NOT NULL AND date(tanggal_acara) >= date('now','localtime')
      AND (? IS NULL OR rt_id = ? OR rt_id IS NULL)
    ORDER BY tanggal_acara LIMIT 3`).all(...rtBind);
  const pengumuman = db.prepare(`
    SELECT * FROM pengumuman
    WHERE (? IS NULL OR rt_id = ? OR rt_id IS NULL)
    ORDER BY created_at DESC LIMIT 5`).all(...rtBind);
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get();

  const ctx = { title: 'Dashboard', stats, chart: JSON.stringify(chart), tonight, upcomingAgenda, pengumuman, settings, rt, rtKode: rt ? rt.kode : null };

  if (u.role === 'warga') {
    const kk = db.prepare('SELECT * FROM kk WHERE id=?').get(u.kk_id);
    const anggota = db.prepare('SELECT * FROM warga WHERE kk_id=? ORDER BY CASE status_keluarga WHEN \'Kepala Keluarga\' THEN 0 ELSE 1 END').all(u.kk_id);
    const tagihan = db.prepare(`
      SELECT t.*, it.nama jenis FROM iuran_tagihan t JOIN iuran_type it ON it.id=t.iuran_type_id
      WHERE t.kk_id=? AND t.tahun=? ORDER BY t.bulan`).all(u.kk_id, tahun);
    const tunggakan = db.prepare("SELECT COUNT(*) c FROM iuran_tagihan WHERE kk_id=? AND status='Belum' AND (tahun<? OR (tahun=? AND bulan<?))").get(
      u.kk_id, tahun, tahun, now.getMonth() + 1);
    const setoran = db.prepare('SELECT s.*, it.nama jenis FROM iuran_setoran s JOIN iuran_type it ON it.id=s.iuran_type_id WHERE s.kk_id=? ORDER BY s.created_at DESC LIMIT 5').all(u.kk_id);
    const aduan = db.prepare('SELECT * FROM aduan WHERE kk_id=? ORDER BY created_at DESC LIMIT 3').all(u.kk_id);
    Object.assign(ctx, { kk, anggota, tagihan, tunggakanCount: tunggakan.c, setoran, aduan });
    return res.render('dashboard/warga', ctx);
  }

  const pendingSetoran = db.prepare(`
    SELECT COUNT(*) c FROM iuran_setoran s JOIN kk k ON k.id = s.kk_id
    WHERE s.status = 'Pending' AND (? IS NULL OR k.rt_id = ?)`).get(...rtBind).c;
  const suratPending = db.prepare(`
    SELECT COUNT(*) c FROM surat_pengajuan s JOIN kk k ON k.id = s.kk_id
    WHERE s.status IN ('Diajukan','Diproses') AND (? IS NULL OR k.rt_id = ?)`).get(...rtBind).c;
  const aduanPending = db.prepare(`
    SELECT COUNT(*) c FROM aduan a JOIN kk k ON k.id = a.kk_id
    WHERE a.status = 'Menunggu' AND (? IS NULL OR k.rt_id = ?)`).get(...rtBind).c;
    Object.assign(ctx, { pendingSetoran, suratPending, aduanPending, langganan: pengingatLangganan(req, u) });
  return res.render('dashboard/pengurus', ctx);
};
