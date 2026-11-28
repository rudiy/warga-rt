const db = require('../config/db');
const H = require('../utils/helpers');

function flashBack(res, msg, to) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect(to);
}

function denyRt(res, msg) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: msg });
}

// Hanya pengurus tingkat RW (role admin tanpa rt_id) yang boleh mengelola daftar RT
function isRwAdmin(u) {
  return u.role === 'admin' && !u.rt_id;
}

function needRw(req, res) {
  if (isRwAdmin(req.session.user)) return true;
  denyRt(res, 'Hanya pengurus tingkat RW yang dapat mengelola daftar RT.');
  return false;
}

const FIELDS = ['kode', 'ketua', 'sekretaris', 'bendahara', 'telp', 'email', 'alamat'];

function readForm(body) {
  const f = {};
  FIELDS.forEach((k) => { f[k] = String(body[k] == null ? '' : body[k]).trim(); });
  // Checkbox tidak terkirim saat kosong -> bentuk form mengirim penanda aktif_set
  f.aktif = body.aktif_set === '1' ? (body.aktif ? 1 : 0) : 1;
  return f;
}

// GET /rt-admin — daftar RT beserta jumlah KK & jiwa per RT
exports.getIndex = (req, res) => {
  const u = req.session.user;
  const isRw = isRwAdmin(u);
  const rows = db.prepare(`
    SELECT rt.*,
      (SELECT COUNT(*) FROM kk k WHERE k.rt_id = rt.id AND k.status_keluarga = 'Aktif') AS kk_aktif,
      (SELECT COUNT(*) FROM kk k WHERE k.rt_id = rt.id) AS kk_total,
      (SELECT COUNT(*) FROM warga w JOIN kk k ON k.id = w.kk_id WHERE k.rt_id = rt.id) AS jiwa,
      (SELECT COUNT(*) FROM users usr WHERE usr.rt_id = rt.id AND usr.aktif = 1) AS pengurus
    FROM rt
    ORDER BY rt.kode
  `).all();
  // Admin tingkat RT hanya boleh melihat barisnya sendiri
  const daftar = isRw ? rows : rows.filter((r) => u.rt_id != null && r.id === u.rt_id);
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get();
  const totals = {
    rt: daftar.length,
    kk: daftar.reduce((s, r) => s + r.kk_aktif, 0),
    jiwa: daftar.reduce((s, r) => s + r.jiwa, 0),
  };
  res.render('rt/index', {
    title: 'Daftar RT', settings, daftar, isRw, totals,
    rtId: isRw ? null : u.rt_id,
  });
};

// POST /rt-admin/tambah (pengurus RW saja)
exports.postTambah = (req, res) => {
  if (!needRw(req, res)) return;
  const f = readForm(req.body);
  if (!f.kode) return flashBack(res, 'Kode RT wajib diisi (mis. "RT 07").', '/rt-admin');
  if (db.prepare('SELECT id FROM rt WHERE kode = ?').get(f.kode)) {
    return flashBack(res, 'Kode "' + f.kode + '" sudah terdaftar.', '/rt-admin');
  }
  db.prepare('INSERT INTO rt (kode, ketua, sekretaris, bendahara, telp, email, alamat, aktif) VALUES (?,?,?,?,?,?,?,?)')
    .run(f.kode, f.ketua || null, f.sekretaris || null, f.bendahara || null, f.telp || null, f.email || null, f.alamat || null, f.aktif);
  return flashBack(res, 'RT "' + f.kode + '" berhasil ditambahkan.', '/rt-admin');
};

// POST /rt-admin/edit/:id (pengurus RW saja)
exports.postEdit = (req, res) => {
  if (!needRw(req, res)) return;
  const r = db.prepare('SELECT * FROM rt WHERE id=?').get(req.params.id);
  if (!r) return flashBack(res, 'RT tidak ditemukan.', '/rt-admin');
  const f = readForm(req.body);
  if (!f.kode) return flashBack(res, 'Kode RT wajib diisi (mis. "RT 07").', '/rt-admin');
  const dup = db.prepare('SELECT id FROM rt WHERE kode = ? AND id <> ?').get(f.kode, r.id);
  if (dup) return flashBack(res, 'Kode "' + f.kode + '" sudah dipakai RT lain.', '/rt-admin');
  db.prepare('UPDATE rt SET kode=?, ketua=?, sekretaris=?, bendahara=?, telp=?, email=?, alamat=?, aktif=? WHERE id=?')
    .run(f.kode, f.ketua || null, f.sekretaris || null, f.bendahara || null, f.telp || null, f.email || null, f.alamat || null, f.aktif, r.id);
  return flashBack(res, 'Data RT "' + f.kode + '" berhasil diperbarui.', '/rt-admin');
};

// POST /rt-admin/aktifkan/:id — nonaktifkan/aktifkan RT (pengurus RW saja)
exports.postToggle = (req, res) => {
  if (!needRw(req, res)) return;
  const r = db.prepare('SELECT * FROM rt WHERE id=?').get(req.params.id);
  if (!r) return flashBack(res, 'RT tidak ditemukan.', '/rt-admin');
  const adaKk = db.prepare("SELECT COUNT(*) c FROM kk WHERE rt_id=? AND status_keluarga='Aktif'").get(r.id).c;
  db.prepare('UPDATE rt SET aktif=? WHERE id=?').run(r.aktif ? 0 : 1, r.id);
  const msg = r.aktif
    ? 'RT "' + r.kode + '" dinonaktifkan. Seluruh datanya (termasuk ' + adaKk + ' KK aktif) tetap tersimpan dan masih tampil pada tampilan gabungan.'
    : 'RT "' + r.kode + '" diaktifkan kembali.';
  return flashBack(res, msg, '/rt-admin');
};

// POST /rt-admin/ttd — unggah tanda tangan & stempel RT (ketua RT untuk RT-nya sendiri; pengurus RW bebas)
exports.postTtd = (req, res) => {
  const u = req.session.user;
  let rtId;
  if (isRwAdmin(u)) {
    rtId = parseInt(String(req.body.rt_id || ''), 10);
    if (!rtId || !db.prepare('SELECT id FROM rt WHERE id=?').get(rtId)) return flashBack(res, 'Pilih RT tujuan.', '/rt-admin');
  } else {
    if (!u.rt_id) return flashBack(res, 'Akun Anda tidak terhubung ke RT manapun. Hubungi pengurus RW.', '/rt-admin');
    rtId = u.rt_id;
  }
  const r = db.prepare('SELECT * FROM rt WHERE id=?').get(rtId);
  if (!r) return flashBack(res, 'RT tidak ditemukan.', '/rt-admin');
  const files = req.files || {};
  const fs = require('fs');
  const path = require('path');
  let berubah = [];
  for (const [field, col] of [['ttd', 'ttd_url'], ['stempel', 'stempel_url']]) {
    if (!files[field] || !files[field][0]) continue;
    const url = H.saveUpload(files[field][0]);
    const lama = r[col];
    if (lama && /^\/uploads\//.test(lama)) {
      try { fs.unlinkSync(path.join(__dirname, '..', 'public', lama)); } catch (e) { /* abaikan */ }
    }
    db.prepare('UPDATE rt SET ' + col + '=? WHERE id=?').run(url, rtId);
    berubah.push(field === 'ttd' ? 'tanda tangan' : 'stempel');
  }
  if (req.body.hapus_ttd) {
    if (r.ttd_url && /^\/uploads\//.test(r.ttd_url)) { try { fs.unlinkSync(path.join(__dirname, '..', 'public', r.ttd_url)); } catch (e) {} }
    db.prepare("UPDATE rt SET ttd_url='' WHERE id=?").run(rtId);
    berubah.push('tanda tangan dihapus');
  }
  if (req.body.hapus_stempel) {
    if (r.stempel_url && /^\/uploads\//.test(r.stempel_url)) { try { fs.unlinkSync(path.join(__dirname, '..', 'public', r.stempel_url)); } catch (e) {} }
    db.prepare("UPDATE rt SET stempel_url='' WHERE id=?").run(rtId);
    berubah.push('stempel dihapus');
  }
  if (!berubah.length) return flashBack(res, 'Pilih file gambar tanda tangan/stempel terlebih dahulu.', '/rt-admin');
  flashBack(res, 'Gambar ' + berubah.join(' & ') + ' untuk ' + r.kode + ' tersimpan. Surat ' + r.kode + ' akan otomatis memakai tanda tangan/stempel ini saat dicetak.', '/rt-admin');
};
