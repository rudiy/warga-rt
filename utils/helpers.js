// Helper global untuk view & controller
function formatRp(n) {
  const v = Math.round(Number(n) || 0);
  const neg = v < 0 ? '-' : '';
  return neg + 'Rp ' + Math.abs(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

const BULAN_ID = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
const BULAN_SINGKAT = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Ags','Sep','Okt','Nov','Des'];
const HARI_ID = ['Minggu','Senin','Selasa','Rabu','Kamis','Jumat','Sabtu'];

function fmtDate(s) {
  if (!s) return '-';
  const d = new Date(String(s).replace(' ', 'T'));
  if (isNaN(d)) return s;
  return `${d.getDate()} ${BULAN_ID[d.getMonth()]} ${d.getFullYear()}`;
}

function fmtDateTime(s) {
  if (!s) return '-';
  const d = new Date(String(s).replace(' ', 'T'));
  if (isNaN(d)) return s;
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getDate()} ${BULAN_SINGKAT[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function today() {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Nomor surat: 001/RT05/XI/2026 (kodeRt mis. 'RT 05')
function nomorSurat(seq, tanggal, kodeRt) {
  const d = tanggal ? new Date(String(tanggal).replace(' ', 'T')) : new Date();
  const romawi = ['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'][d.getMonth()];
  const rt = String(kodeRt || 'RT05').replace(/\s+/g, '');
  return `${String(seq).padStart(3, '0')}/${rt}/${romawi}/${d.getFullYear()}`;
}

// Scope RT untuk query:
// - admin dengan rt_id NULL (pengurus RW) -> filter pilihan di session.rt_filter (NULL = semua RT)
// - pengurus RT -> rt_id miliknya
// - warga -> NULL (sudah terbatas via kk_id)
// Pola SQL: `AND (? IS NULL OR x.rt_id = ?)` dengan bind [rtId, rtId].
// Untuk pengumuman (rt_id NULL = pengumuman RW untuk semua RT):
// `AND (? IS NULL OR pengumuman.rt_id = ? OR pengumuman.rt_id IS NULL)`.
function scopeRt(req) {
  const u = (req.session && req.session.user) || {};
  if (u.role === 'warga') return null;
  if (u.role === 'admin' && !u.rt_id) {
    return req.session.rt_filter == null ? null : req.session.rt_filter;
  }
  return u.rt_id || null;
}

// Simpan file upload (foto bukti/nota) -> returns relative URL.
// File disimpan per organisasi: /uploads/org-<id>/...
const path = require('path');
const fs = require('fs');
function orgSegment() {
  try {
    const st = require('../config/db').als.getStore();
    return 'org-' + (st && st.org ? Number(st.org.id) : 1);
  } catch (e) { return 'org-1'; }
}
function saveUpload(file) {
  if (!file) return '';
  const sub = orgSegment();
  const dir = path.join(__dirname, '..', 'public', 'uploads', sub);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const name = Date.now() + '-' + Math.round(Math.random() * 1e6) + path.extname(file.originalname).toLowerCase();
  fs.writeFileSync(path.join(dir, name), file.buffer);
  return '/uploads/' + sub + '/' + name;
}

// Bangkitkan CSV (dengan BOM agar Excel membaca UTF-8)
function toCsv(rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '\uFEFF' + rows.map((r) => r.map(esc).join(';')).join('\r\n');
}

// JSON aman untuk disisipkan di dalam <script> (mencegah breakout </script>)
function scriptJson(data) {
  const s = typeof data === 'string' ? data : JSON.stringify(data);
  return s.replace(/[<>&]/g, (c) => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' }[c]));
}

// Ukuran file untuk panel superadmin (koma desimal gaya Indonesia)
function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1073741824) return (v / 1073741824).toFixed(2).replace('.', ',') + ' GB';
  if (v >= 1048576) return (v / 1048576).toFixed(1).replace('.', ',') + ' MB';
  return Math.round(v / 1024) + ' KB';
}

module.exports = { formatRp, fmtDate, fmtDateTime, today, nomorSurat, saveUpload, toCsv, scriptJson, scopeRt, fmtBytes, BULAN_ID, BULAN_SINGKAT, HARI_ID };
