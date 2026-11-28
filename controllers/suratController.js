const db = require('../config/db');
const H = require('../utils/helpers');

const JENIS_SURAT = [
  'Surat Keterangan Domisili',
  'Pengantar KTP',
  'Pengantar KK',
  'SKTM',
  'Izin Keramaian',
  'Keterangan Usaha'
];
const STATUS = ['Diajukan', 'Diproses', 'Disetujui', 'Ditolak'];

function flash(res, msg, to) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  return res.redirect(to);
}

function isPengurus(u) {
  return u.role === 'admin' || u.role === 'sekretaris';
}

// 403 dengan halaman error standar (pola module lain)
function forbidden(res, msg) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: msg });
}

// Scope RT request: pengurus RW = filter session (NULL = gabungan semua RT),
// pengurus RT = rt_id miliknya, warga = NULL (sudah terbatas via kk_id).
function rtScope(req) {
  return H.scopeRt(req);
}

function getSettings() {
  return db.prepare('SELECT * FROM settings WHERE id = 1').get();
}

// Baris rt milik KK pemohon (fallback NULL aman untuk kop surat)
function getRt(rtId) {
  return rtId ? db.prepare('SELECT * FROM rt WHERE id = ?').get(rtId) || null : null;
}

const BASE_SELECT = `
  SELECT s.*, w.nama AS nama_pemohon, w.nik AS nik_pemohon, k.nomor_kk, k.blok,
         k.rt_id AS kk_rt_id, rrt.kode AS rt_kode
  FROM surat_pengajuan s
  LEFT JOIN warga w ON w.id = s.warga_id
  JOIN kk k ON k.id = s.kk_id
  LEFT JOIN rt rrt ON rrt.id = k.rt_id`;

// GET /surat — daftar pengajuan (cabang pengurus vs warga)
exports.index = (req, res) => {
  const u = req.session.user;
  const rtId = rtScope(req);
  const statusQ = STATUS.includes(req.query.status) ? req.query.status : '';
  let rows;
  if (isPengurus(u)) {
    // pengurus: surat KK lingkungan RT-nya (pengurus RW tanpa filter = gabungan)
    const scopeF = ' AND (? IS NULL OR k.rt_id = ?)';
    rows = statusQ
      ? db.prepare(BASE_SELECT + ' WHERE s.status = ?' + scopeF + ' ORDER BY s.created_at DESC').all(statusQ, rtId, rtId)
      : db.prepare(BASE_SELECT + ' WHERE 1 = 1' + scopeF + ' ORDER BY s.created_at DESC').all(rtId, rtId);
  } else {
    // warga: pengajuan milik KK sendiri
    rows = statusQ
      ? db.prepare(BASE_SELECT + ' WHERE s.kk_id = ? AND s.status = ? ORDER BY s.created_at DESC').all(u.kk_id || 0, statusQ)
      : db.prepare(BASE_SELECT + ' WHERE s.kk_id = ? ORDER BY s.created_at DESC').all(u.kk_id || 0);
  }
  res.render('surat/index', {
    title: 'Surat Pengantar',
    rows,
    statusQ,
    isPengurus: isPengurus(u),
    counts: STATUS.map((st) => ({
      status: st,
      c: db.prepare('SELECT COUNT(*) c FROM surat_pengajuan s JOIN kk k ON k.id = s.kk_id WHERE s.status = ? AND (? IS NULL OR k.rt_id = ?)').get(st, rtId, rtId).c
    }))
  });
};

// GET /surat/ajukan — form pengajuan
exports.getAjukan = (req, res) => {
  const u = req.session.user;
  const rtId = rtScope(req);
  let kkId;
  if (u.role === 'warga') {
    kkId = u.kk_id;
  } else {
    const first = db.prepare("SELECT id FROM kk WHERE status_keluarga = 'Aktif' AND (? IS NULL OR rt_id = ?) ORDER BY blok LIMIT 1").get(rtId, rtId);
    kkId = Number(req.query.kk_id) || u.kk_id || (first ? first.id : 0);
  }
  const kkList = isPengurus(u)
    ? db.prepare("SELECT id, nomor_kk, blok FROM kk WHERE status_keluarga = 'Aktif' AND (? IS NULL OR rt_id = ?) ORDER BY blok").all(rtId, rtId)
    : [];
  // KK yang diluar lingkup RT treated as not found (tetap aman utk pengurus RT)
  const kk = kkId ? db.prepare('SELECT * FROM kk WHERE id = ? AND (? IS NULL OR rt_id = ?)').get(kkId, rtId, rtId) : null;
  const anggota = kk
    ? db.prepare("SELECT * FROM warga WHERE kk_id = ? ORDER BY CASE status_keluarga WHEN 'Kepala Keluarga' THEN 0 ELSE 1 END").all(kk.id)
    : [];
  res.render('surat/ajukan', {
    title: 'Ajukan Surat',
    jenisList: JENIS_SURAT,
    kk,
    kkList,
    anggota,
    isPengurus: isPengurus(u)
  });
};

// POST /surat/ajukan — simpan pengajuan (semua role)
exports.postAjukan = (req, res) => {
  const u = req.session.user;
  const rtId = rtScope(req);
  const jenis = String(req.body.jenis_surat || '').trim();
  const keperluan = String(req.body.keperluan || '').trim();
  const dataTambahan = String(req.body.data_tambahan || '').trim();
  const wargaId = Number(req.body.warga_id) || null;
  if (!JENIS_SURAT.includes(jenis)) return flash(res, 'Jenis surat tidak valid.', '/surat/ajukan');
  if (!keperluan) return flash(res, 'Keperluan wajib diisi.', '/surat/ajukan');

  // warga selalu pakai kk_id session; pengurus boleh memilih KK (hanya lingkungan RT-nya)
  let kkId = u.role === 'warga' ? u.kk_id : Number(req.body.kk_id) || u.kk_id || null;
  if (!kkId) return flash(res, 'Data KK Anda belum terdaftar. Hubungi Sekretaris RT.', '/surat/ajukan');
  const kk = db.prepare('SELECT * FROM kk WHERE id = ? AND (? IS NULL OR rt_id = ?)').get(kkId, rtId, rtId);
  if (!kk) return flash(res, 'KK tidak ditemukan di lingkup RT Anda.', '/surat/ajukan');

  let warga = null;
  if (wargaId) {
    warga = db.prepare('SELECT * FROM warga WHERE id = ? AND kk_id = ?').get(wargaId, kk.id);
    if (!warga) return flash(res, 'Pemohon harus anggota KK yang dipilih.', '/surat/ajukan');
  } else {
    warga = db.prepare("SELECT * FROM warga WHERE kk_id = ? AND status_keluarga = 'Kepala Keluarga' LIMIT 1").get(kk.id)
      || db.prepare('SELECT * FROM warga WHERE kk_id = ? LIMIT 1').get(kk.id);
  }

  const info = db.prepare(`
    INSERT INTO surat_pengajuan (kk_id, warga_id, user_id, jenis_surat, keperluan, data_tambahan, status)
    VALUES (?,?,?,?,?,?, 'Diajukan')`)
    .run(kk.id, warga ? warga.id : null, u.id, jenis, keperluan, dataTambahan || null);
  return flash(res, 'Pengajuan surat berhasil dikirim. Menunggu verifikasi pengurus.', '/surat/detail/' + info.lastInsertRowid);
};

// POST /surat/status/:id — ubah status (admin+sekretaris, hanya RT sendiri/gabungan RW)
exports.postStatus = (req, res) => {
  const u = req.session.user;
  const rtId = rtScope(req);
  const id = Number(req.params.id);
  const statusBaru = String(req.body.status || '').trim();
  const catatan = String(req.body.catatan || '').trim();
  const s = db.prepare(BASE_SELECT + ' WHERE s.id = ?').get(id);
  if (!s) return flash(res, 'Pengajuan tidak ditemukan.', '/surat');
  if (rtId != null && s.kk_rt_id !== rtId) {
    return forbidden(res, 'Anda hanya dapat memverifikasi surat dari RT Anda sendiri.');
  }
  if (!STATUS.includes(statusBaru)) return flash(res, 'Status tidak valid.', '/surat/detail/' + id);

  let nomorSurat = s.nomor_surat;
  if (statusBaru === 'Disetujui' && !nomorSurat) {
    // Penomoran PER RT: urutkan dari surat bernomor milik KK di RT yang sama pada periode (tahun) berjalan
    const tahun = new Date().getFullYear();
    const rtRow = getRt(s.kk_rt_id);
    const seq = db.prepare(`
      SELECT COUNT(*) c FROM surat_pengajuan s2 JOIN kk k2 ON k2.id = s2.kk_id
      WHERE s2.nomor_surat IS NOT NULL AND s2.nomor_surat LIKE ? AND (? IS NULL OR k2.rt_id = ?)`)
      .get('%/' + tahun, s.kk_rt_id, s.kk_rt_id).c + 1;
    nomorSurat = H.nomorSurat(seq, H.today(), rtRow ? rtRow.kode : null);
  }

  db.prepare(`
    UPDATE surat_pengajuan
    SET status = ?, nomor_surat = ?, catatan_pengurus = ?, processed_by = ?, processed_at = datetime('now','localtime')
    WHERE id = ?`)
    .run(statusBaru, nomorSurat, catatan || s.catatan_pengurus, u.id, id);
  return flash(res, 'Status surat diubah menjadi ' + statusBaru + (nomorSurat && nomorSurat !== s.nomor_surat ? ' (nomor: ' + nomorSurat + ')' : ''), '/surat/detail/' + id);
};

// GET /surat/detail/:id
exports.detail = (req, res) => {
  const u = req.session.user;
  const rtId = rtScope(req);
  const s = db.prepare(BASE_SELECT + ' WHERE s.id = ?').get(Number(req.params.id));
  if (!s) return res.status(404).render('error', { title: 'Tidak Ditemukan', message: 'Pengajuan surat tidak ditemukan.' });
  if (!isPengurus(u) && s.kk_id !== u.kk_id) {
    return forbidden(res, 'Anda hanya dapat mengakses surat keluarga Anda sendiri.');
  }
  if (isPengurus(u) && rtId != null && s.kk_rt_id !== rtId) {
    return forbidden(res, 'Anda hanya dapat mengakses surat dari RT Anda sendiri.');
  }
  const pemohon = s.warga_id ? db.prepare('SELECT * FROM warga WHERE id = ?').get(s.warga_id) : null;
  const kk = db.prepare('SELECT * FROM kk WHERE id = ?').get(s.kk_id);
  const processedBy = s.processed_by ? db.prepare('SELECT nama FROM users WHERE id = ?').get(s.processed_by) : null;
  res.render('surat/detail', {
    title: 'Detail Surat',
    s,
    pemohon,
    kk,
    rt: getRt(s.kk_rt_id),
    processedBy,
    isPengurus: isPengurus(u),
    statusList: STATUS,
    settings: getSettings()
  });
};

// GET /surat/cetak/:id — halaman cetak formal dengan kop surat PER RT
exports.cetak = (req, res) => {
  const u = req.session.user;
  const rtId = rtScope(req);
  const s = db.prepare(BASE_SELECT + ' WHERE s.id = ?').get(Number(req.params.id));
  if (!s) return res.status(404).render('error', { title: 'Tidak Ditemukan', message: 'Pengajuan surat tidak ditemukan.' });
  if (!isPengurus(u) && s.kk_id !== u.kk_id) {
    return forbidden(res, 'Anda hanya dapat mencetak surat keluarga Anda sendiri.');
  }
  if (isPengurus(u) && rtId != null && s.kk_rt_id !== rtId) {
    return forbidden(res, 'Anda hanya dapat mencetak surat dari RT Anda sendiri.');
  }
  if (s.status !== 'Disetujui' || !s.nomor_surat) {
    return flash(res, 'Surat hanya dapat dicetak setelah berstatus Disetujui.', '/surat/detail/' + s.id);
  }
  const pemohon = s.warga_id ? db.prepare('SELECT * FROM warga WHERE id = ?').get(s.warga_id) : null;
  const kk = db.prepare('SELECT * FROM kk WHERE id = ?').get(s.kk_id);
  res.render('surat/cetak', {
    title: 'Cetak Surat ' + s.nomor_surat,
    s,
    pemohon,
    kk,
    rt: getRt(s.kk_rt_id),
    settings: getSettings()
  });
};
