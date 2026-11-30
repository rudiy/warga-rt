// Pembaca file impor (CSV / XLSX / XLS) menjadi array-of-array lalu objek per baris.
// Dipakai modul PBB. Modul lama (kkController) punya salinan sendiri dan sengaja
// tidak diubah supaya alur impor KK & warga yang sudah berjalan tidak tersentuh.
const XLSX = require('xlsx');

function normHeader(h) {
  return String(h || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function cellToStr(v) {
  if (v == null) return '';
  if (v instanceof Date) {
    const p = (x) => String(x).padStart(2, '0');
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  return String(v).trim();
}

// 'YYYY-M-D' | 'DD/MM/YYYY' | 'DD-MM-YYYY' -> 'YYYY-MM-DD' ('' bila tidak dikenali)
function normTanggal(s) {
  s = String(s || '').trim();
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
    const [y, m, d] = s.split('-');
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  const m2 = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m2) return `${m2[3]}-${String(m2[2]).padStart(2, '0')}-${String(m2[1]).padStart(2, '0')}`;
  return '';
}

function detectDelim(text) {
  const line = (text.split(/\r?\n/)[0] || '');
  const c = {
    ';': (line.match(/;/g) || []).length,
    ',': (line.match(/,/g) || []).length,
    '\t': (line.match(/\t/g) || []).length,
  };
  if (c['\t'] >= c[';'] && c['\t'] >= c[','] && c['\t'] > 0) return '\t';
  return c[';'] >= c[','] ? ';' : ',';
}

function csvToAoa(text, delim) {
  text = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  row.push(field);
  rows.push(row);
  return rows;
}

// Buffer file upload -> array of array (baris CSV maupun lembar Excel pertama)
function bacaFile(file) {
  if (/\.csv$/i.test(file.originalname)) {
    const text = file.buffer.toString('utf8');
    return csvToAoa(text, detectDelim(text));
  }
  const wb = XLSX.read(file.buffer, { type: 'buffer', cellDates: true });
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
}

// Cari baris header (baris pertama dengan >= 2 sel terisi) lalu petakan kolom
// memakai headerMap; hasil: { rows: [{field: nilai}], fields: [...] }
function aoaToRows(aoa, headerMap) {
  let hi = -1;
  for (let i = 0; i < aoa.length; i++) {
    if (aoa[i].filter((c) => cellToStr(c) !== '').length >= 2) { hi = i; break; }
  }
  if (hi < 0) return { rows: [], fields: [] };
  const fields = aoa[hi].map((c) => headerMap[normHeader(cellToStr(c))] || null);
  const out = [];
  for (let i = hi + 1; i < aoa.length; i++) {
    const r = aoa[i];
    if (!r || r.every((c) => cellToStr(c) === '')) continue;
    const obj = {};
    fields.forEach((f, idx) => { if (f) obj[f] = cellToStr(r[idx]); });
    out.push(obj);
  }
  return { rows: out, fields };
}

// 'RT 05' / '05' / 'rt5' -> baris rt dari rtList (match pada kode)
function findRt(str, rtList) {
  const s = String(str || '').toUpperCase().replace(/\s+/g, '');
  if (!s) return null;
  const hit = rtList.find((r) => r.kode.toUpperCase().replace(/\s+/g, '') === s);
  if (hit) return hit;
  const digits = s.replace(/[^0-9]/g, '').replace(/^0+/, '');
  if (digits) return rtList.find((r) => r.kode.replace(/[^0-9]/g, '').replace(/^0+/, '') === digits) || null;
  return null;
}

module.exports = { normHeader, cellToStr, normTanggal, detectDelim, csvToAoa, bacaFile, aoaToRows, findRt };
