// Integrasi notifikasi WhatsApp via Fonnte (https://fonnte.com)
// Semua fungsi aman dipanggil tanpa await-ceremony: kegagalan hanya dicatat ke wa_log.
const db = require('../config/db');
const H = require('../utils/helpers');

const FONNTE_URL = 'https://api.fonnte.com/send';

function cfg() {
  const s = db.prepare('SELECT wa_enabled, wa_token, wa_reminder_day FROM settings WHERE id=1').get() || {};
  return {
    enabled: !!s.wa_enabled && !!String(s.wa_token || '').trim(),
    token: String(s.wa_token || '').trim(),
    reminderDay: Math.min(28, Math.max(1, parseInt(s.wa_reminder_day, 10) || 25)),
  };
}

// 0812xxx / 62812xxx / 812xxx -> 62812xxx ; null jika tidak valid
function normalizePhone(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('62') && d.length >= 10) return d;
  if (d.startsWith('0') && d.length >= 10) return '62' + d.slice(1);
  if (d.startsWith('8') && d.length >= 10) return '62' + d;
  return null;
}

async function fonnteSend(token, target, message) {
  try {
    const res = await fetch(FONNTE_URL, {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ target, message }).toString(),
      signal: AbortSignal.timeout(10000),
    });
    const j = await res.json().catch(() => ({}));
    return { ok: !!j.status, detail: j.reason || (j.status ? 'ok' : 'respons tidak dikenali') };
  } catch (e) {
    return { ok: false, detail: e.message };
  }
}

function log({ kk_id, tujuan, jenis, periode, ref_id, status, pesan, detail }) {
  db.prepare('INSERT INTO wa_log (kk_id, tujuan, jenis, periode, ref_id, status, pesan, detail) VALUES (?,?,?,?,?,?,?,?)')
    .run(kk_id || null, tujuan, jenis, periode || null, ref_id || null, status, pesan, detail || '');
}

// ===== Query data warga =====
// Nomor WA kepala keluarga aktif dalam scope RT (rtId null = semua RT)
function nomorKkAktif(rtId) {
  return db.prepare(`
    SELECT k.id AS kk_id, k.rt_id, k.blok, w.nama, w.whatsapp
    FROM kk k JOIN warga w ON w.kk_id = k.id AND w.status_keluarga = 'Kepala Keluarga'
    WHERE k.status_keluarga = 'Aktif' AND w.whatsapp IS NOT NULL AND w.whatsapp != ''
      AND (? IS NULL OR k.rt_id = ?)`).all(rtId, rtId);
}

function tagihanBelum(kkId, bulan, tahun) {
  return db.prepare(`
    SELECT t.jumlah, it.nama FROM iuran_tagihan t JOIN iuran_type it ON it.id = t.iuran_type_id
    WHERE t.kk_id = ? AND t.bulan = ? AND t.tahun = ? AND t.status = 'Belum'`).all(kkId, bulan, tahun);
}

// ===== Pesan-pesan =====
function pesanPengingat(row, rtKode, bulan, tahun, daftar) {
  const total = daftar.reduce((a, t) => a + t.jumlah, 0);
  const rincian = daftar.map((t) => `• ${t.nama}: ${H.formatRp(t.jumlah)}`).join('\n');
  return `*PENGINGAT IURAN ${rtKode}*\n` +
    `Yth. ${row.nama} (${row.blok})\n\n` +
    `Tagihan ${H.BULAN_ID[bulan - 1]} ${tahun} belum lunas:\n${rincian}\n` +
    `_Total: ${H.formatRp(total)}_\n\n` +
    `Silakan bayar lewat aplikasi (menu Iuran) atau tunai ke bendahara. Terima kasih 🙏`;
}

function pesanKuitansi(s, rtKode, url) {
  const kk = db.prepare('SELECT blok FROM kk WHERE id=?').get(s.kk_id) || {};
  const kepala = db.prepare("SELECT nama, whatsapp FROM warga WHERE kk_id=? AND status_keluarga='Kepala Keluarga'").get(s.kk_id) || {};
  return `*KUITANSI IURAN ${rtKode}*\n` +
    `No: ${s.nomor_kuitansi}\n` +
    `Tgl: ${H.fmtDate(H.today())}\n` +
    `Dari: ${kepala.nama || '-'} (${kk.blok || '-'})\n` +
    `Untuk: ${s.jenis} ${H.BULAN_ID[s.bulan - 1]} ${s.tahun}\n` +
    `Jumlah: *${H.formatRp(s.jumlah)}*\n` +
    `Metode: ${s.metode}\n\n` +
    (url ? `Cetak kuitansi: ${url}\n\n` : '') +
    `Terima kasih atas pembayaran iurannya 🙏`;
}

function pesanBlast(p, rtKode) {
  let m = `*${p.tipe.toUpperCase()} ${rtKode}*\n*${p.judul}*\n\n${p.isi}`;
  if (p.tanggal_acara) {
    m += `\n\n📅 ${H.fmtDate(p.tanggal_acara)}${p.jam ? ', ' + p.jam : ''}${p.lokasi ? '\n📍 ' + p.lokasi : ''}`;
  }
  return m;
}

// ===== Aksi kirim =====
// Pengingat bulanan untuk satu RT (rtId null = semua RT). Anti-duplikat per KK per periode.
async function kirimPengingat(rtId, bulan, tahun, baseUrl) {
  const c = cfg();
  if (!c.enabled) return { skipped: true, reason: 'WhatsApp belum diaktifkan di Pengaturan.' };
  const periode = `${tahun}-${String(bulan).padStart(2, '0')}`;
  const rows = nomorKkAktif(rtId);
  let sent = 0, skip = 0, fail = 0;
  for (const row of rows) {
    const daftar = tagihanBelum(row.kk_id, bulan, tahun);
    if (!daftar.length) { skip++; continue; }
    const sudah = db.prepare("SELECT 1 FROM wa_log WHERE kk_id=? AND jenis='pengingat_iuran' AND periode=? AND status='sukses'")
      .get(row.kk_id, periode);
    if (sudah) { skip++; continue; }
    const to = normalizePhone(row.whatsapp);
    if (!to) { skip++; continue; }
    const rtKode = (db.prepare('SELECT kode FROM rt WHERE id=?').get(row.rt_id) || {}).kode || rtNamaFallback();
    const pesan = pesanPengingat(row, rtKode, bulan, tahun, daftar);
    const r = await fonnteSend(c.token, to, pesan);
    log({ kk_id: row.kk_id, tujuan: to, jenis: 'pengingat_iuran', periode, status: r.ok ? 'sukses' : 'gagal', pesan, detail: r.detail + (baseUrl ? '' : '') });
    r.ok ? sent++ : fail++;
  }
  return { sent, skip, fail };
}

// Kuitansi digital saat setoran Diterima (dipanggil fire-and-forget dari controller)
async function kirimKuitansi(setoranId, baseUrl) {
  const c = cfg();
  if (!c.enabled) return;
  const s = db.prepare(`
    SELECT s.*, it.nama AS jenis, k.rt_id FROM iuran_setoran s
    JOIN iuran_type it ON it.id = s.iuran_type_id JOIN kk k ON k.id = s.kk_id
    WHERE s.id = ? AND s.status = 'Diterima'`).get(setoranId);
  if (!s) return;
  const kepala = db.prepare("SELECT nama, whatsapp FROM warga WHERE kk_id=? AND status_keluarga='Kepala Keluarga'").get(s.kk_id);
  const to = kepala && normalizePhone(kepala.whatsapp);
  if (!to) return;
  const rtKode = (db.prepare('SELECT kode FROM rt WHERE id=?').get(s.rt_id) || {}).kode || rtNamaFallback();
  const url = baseUrl ? `${baseUrl.replace(/\/$/, '')}/iuran/kuitansi/${s.id}` : '';
  const pesan = pesanKuitansi(s, rtKode, url);
  const r = await fonnteSend(c.token, to, pesan);
  log({ kk_id: s.kk_id, tujuan: to, jenis: 'kuitansi', ref_id: s.id, status: r.ok ? 'sukses' : 'gagal', pesan, detail: r.detail });
}

// Blast pengumuman ke seluruh KK dalam scope pengumuman (rt_id null = semua RT)
async function kirimBlast(pengumumanId, baseUrl) {
  const c = cfg();
  if (!c.enabled) return { skipped: true, reason: 'WhatsApp belum diaktifkan di Pengaturan.' };
  const p = db.prepare('SELECT * FROM pengumuman WHERE id=?').get(pengumumanId);
  if (!p) return { skipped: true, reason: 'Pengumuman tidak ditemukan.' };
  const rows = nomorKkAktif(p.rt_id);
  let sent = 0, fail = 0, skip = 0;
  for (const row of rows) {
    const to = normalizePhone(row.whatsapp);
    if (!to) { skip++; continue; }
    const rtKode = p.rt_id == null ? 'Tingkat RW' : ((db.prepare('SELECT kode FROM rt WHERE id=?').get(p.rt_id) || {}).kode || rtNamaFallback());
    const pesan = pesanBlast(p, rtKode);
    const r = await fonnteSend(c.token, to, pesan);
    log({ kk_id: row.kk_id, tujuan: to, jenis: 'blast_pengumuman', ref_id: p.id, status: r.ok ? 'sukses' : 'gagal', pesan, detail: r.detail });
    r.ok ? sent++ : fail++;
  }
  return { sent, fail, skip };
}

// Kirim tes dari halaman Pengaturan
async function kirimTes(nomor, pesan) {
  const c = cfg();
  if (!c.token) return { ok: false, detail: 'Token Fonnte belum diisi.' };
  const to = normalizePhone(nomor);
  if (!to) return { ok: false, detail: 'Nomor tidak valid (contoh benar: 08123456789).' };
  const r = await fonnteSend(c.token, to, pesan || '*TEST* pesan dari Sistem RT Digital');
  log({ tujuan: to, jenis: 'blast_pengumuman', status: r.ok ? 'sukses' : 'gagal', pesan: pesan || 'test', detail: r.detail });
  return r;
}

function rtNamaFallback() {
  const s = db.prepare('SELECT nama_rt FROM settings WHERE id=1').get() || {};
  return s.nama_rt || 'RT';
}

// Scheduler: panggil dari server.js secara berkala.
// Jika tanggal hari ini == hari pengingat, kirim pengingat bulan berjalan (sekali per periode).
async function cekOtomatis() {
  const c = cfg();
  if (!c.enabled) return;
  const now = new Date();
  if (now.getDate() !== c.reminderDay) return;
  const bulan = now.getMonth() + 1, tahun = now.getFullYear();
  const res = await kirimPengingat(null, bulan, tahun);
  if (res.sent) console.log(`WA pengingat otomatis ${H.BULAN_ID[bulan - 1]} ${tahun}: ${res.sent} terkirim.`);
}

module.exports = { cfg, normalizePhone, fonnteSend, kirimPengingat, kirimKuitansi, kirimBlast, kirimTes, cekOtomatis };
