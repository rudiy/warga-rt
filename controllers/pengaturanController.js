const bcrypt = require('bcryptjs');
const db = require('../config/db');
const wa = require('../utils/wa');
const tenant = require('../utils/tenant');

const ROLES = ['admin', 'bendahara', 'sekretaris', 'warga'];
// Role yang boleh dibuat/diubah oleh admin tingkat RT (tanpa promosi sesama admin)
const ROLES_RT = ['bendahara', 'sekretaris', 'warga'];

function flashBack(res, msg, to) {
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect(to);
}

function denyRt(res, msg) {
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: msg });
}

// Pengurus tingkat RW = role admin tanpa rt_id -> bebas memilih RT (termasuk NULL)
function isRwAdmin(u) {
  return u.role === 'admin' && !u.rt_id;
}

// Admin tingkat RT hanya boleh menyentuh user dengan rt_id yang sama
function inRtScope(u, rowRtId) {
  if (isRwAdmin(u)) return true;
  return u.rt_id != null && rowRtId != null && Number(rowRtId) === Number(u.rt_id);
}

function rtKode(rtId) {
  if (rtId == null) return null;
  return (db.prepare('SELECT kode FROM rt WHERE id=?').get(rtId) || {}).kode || null;
}

// KK yang boleh ditautkan sesuai scope RT
function daftarKkScope(rtId) {
  return db.prepare(`
    SELECT k.id, k.nomor_kk, k.blok, k.rt_id, rt.kode AS rt_kode FROM kk k
    LEFT JOIN rt ON rt.id = k.rt_id
    WHERE k.status_keluarga='Aktif' AND (? IS NULL OR k.rt_id = ?)
    ORDER BY COALESCE(rt.kode, 'ZZ'), k.blok
  `).all(rtId, rtId);
}

// Tentukan rt_id akun baru/dari form. Return { rt_id } atau { error }
function resolveRtId(req, u, role) {
  if (!isRwAdmin(u)) {
    // Admin tingkat RT: selalu RT sendiri, tidak boleh membuat akun lintas RT / tingkat RW
    if (!u.rt_id) return { error: 'Akun Anda tidak terhubung ke RT manapun. Hubungi pengurus RW.' };
    return { rt_id: u.rt_id };
  }
  const raw = String(req.body.rt_id == null ? '' : req.body.rt_id).trim();
  if (raw === 'rw' || raw === '') {
    // Opsi eksplisit 'Seluruh RW (admin tingkat RW)' -> rt_id NULL, hanya untuk role admin
    if (role !== 'admin') {
      return { error: 'Akun ' + role + ' harus termasuk salah satu RT. Pilih RT, atau gunakan role admin untuk tingkat RW.' };
    }
    return { rt_id: null };
  }
  const id = parseInt(raw, 10);
  const row = id ? db.prepare('SELECT id FROM rt WHERE id=? AND aktif=1').get(id) : null;
  if (!row) return { error: 'RT tujuan tidak valid. Pilih salah satu RT atau "Seluruh RW".' };
  return { rt_id: row.id };
}

// GET /pengaturan — profil RW + manajemen user (admin saja)
exports.getIndex = (req, res) => {
  const u = req.session.user;
  const settings = db.prepare('SELECT * FROM settings WHERE id=1').get();
  // Admin tingkat RT hanya melihat akun RT-nya sendiri; akun pemilik aplikasi
  // tidak pernah tampil pada daftar pelanggan (hanya superadmin yang melihatnya)
  const rtId = u.rt_id || null;
  const users = db.prepare(`
    SELECT usr.id, usr.nama, usr.username, usr.role, usr.rt_id, usr.kk_id, usr.aktif, usr.phone, usr.created_at, usr.is_super,
           kk.nomor_kk, kk.blok, rt.kode AS rt_kode
    FROM users usr
    LEFT JOIN kk ON kk.id = usr.kk_id
    LEFT JOIN rt ON rt.id = usr.rt_id
    WHERE (? IS NULL OR usr.rt_id = ?) ${u.is_super ? '' : 'AND COALESCE(usr.is_super,0)=0'}
    ORDER BY CASE usr.role WHEN 'admin' THEN 0 WHEN 'sekretaris' THEN 1 WHEN 'bendahara' THEN 2 ELSE 3 END,
             usr.nama COLLATE NOCASE
  `).all(rtId, rtId);
  const daftarKK = daftarKkScope(rtId);
  const rtRows = db.prepare('SELECT id, kode FROM rt WHERE aktif = 1 ORDER BY kode').all();
  const waLog = db.prepare('SELECT * FROM wa_log ORDER BY created_at DESC LIMIT 25').all();
  const oid = req.orgId == null ? 1 : req.orgId;
  const orgRow = tenant.orgById(oid) || {};
  const paket = { n: tenant.akunCount(oid), max: orgRow.max_akun == null ? null : orgRow.max_akun, sampai: orgRow.langganan_sampai || null };
  res.render('pengaturan/index', {
    title: 'Pengaturan', settings, users, daftarKK, ROLES,
    rtRows, isRw: isRwAdmin(u), rtId, gabungan: rtId == null, waLog, paket,
  });
};

// POST /pengaturan/profil — update settings id=1 (profil tingkat RW, hanya pengurus RW)
exports.postProfil = (req, res) => {
  const u = req.session.user;
  if (!isRwAdmin(u)) return denyRt(res, 'Profil lingkungan tingkat RW hanya dapat diubah oleh pengurus RW.');
  const f = (k) => String(req.body[k] || '').trim();
  db.prepare(`
    UPDATE settings SET nama_rt=?, nama_perumahan=?, kelurahan=?, kecamatan=?, kota=?, provinsi=?,
      kode_pos=?, ketua_nama=?, sekretaris_nama=?, bendahara_nama=?, telp=?, email=?
    WHERE id=1
  `).run(
    f('nama_rt'), f('nama_perumahan'), f('kelurahan'), f('kecamatan'), f('kota'), f('provinsi'),
    f('kode_pos'), f('ketua_nama'), f('sekretaris_nama'), f('bendahara_nama'), f('telp'), f('email')
  );
  return flashBack(res, 'Profil lingkungan berhasil disimpan.', '/pengaturan');
};

// POST /pengaturan/users/tambah
exports.postUserTambah = (req, res) => {
  const u = req.session.user;
  const nama = String(req.body.nama || '').trim();
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const bolehRole = isRwAdmin(u) ? ROLES : ROLES_RT; // admin RT tidak boleh mempromosikan admin
  const role = bolehRole.includes(String(req.body.role)) ? String(req.body.role) : (isRwAdmin(u) ? 'warga' : null);
  if (!isRwAdmin(u) && !role) {
    return flashBack(res, 'Admin tingkat RT hanya dapat membuat akun bendahara, sekretaris, atau warga untuk RT-nya.', '/pengaturan');
  }
  if (!nama || !username) return flashBack(res, 'Nama dan username wajib diisi.', '/pengaturan');
  if (password.length < 6) return flashBack(res, 'Password minimal 6 karakter.', '/pengaturan');
  if (db.prepare('SELECT id FROM users WHERE username=?').get(username) || tenant.usernameTaken(username)) {
    return flashBack(res, 'Username sudah dipakai akun lain.', '/pengaturan');
  }
  // Batas jumlah akun sesuai paket langganan lingkungan ini
  const batas = tenant.bisaTambahAkun(req.orgId == null ? 1 : req.orgId);
  if (!batas.ok) return flashBack(res, batas.reason, '/pengaturan');

  let kk_id = null;
  let kkRt = null;
  if (role === 'warga') {
    kk_id = parseInt(req.body.kk_id, 10) || null;
    const kk = kk_id ? db.prepare('SELECT id, rt_id FROM kk WHERE id=?').get(kk_id) : null;
    if (!kk) return flashBack(res, 'Akun warga harus ditautkan ke salah satu KK.', '/pengaturan');
    const scope = isRwAdmin(u) ? null : u.rt_id;
    if (scope != null && kk.rt_id != null && Number(kk.rt_id) !== Number(scope)) {
      return flashBack(res, 'KK tersebut bukan milik RT Anda.', '/pengaturan');
    }
    kkRt = kk.rt_id || null;
  }

  // rt_id: mengikuti KK untuk warga, selain itu dari pilihan RT
  let rt_id;
  if (role === 'warga') {
    rt_id = kkRt != null ? kkRt : (isRwAdmin(u) ? null : u.rt_id || null);
  } else {
    const r = resolveRtId(req, u, role);
    if (r.error) return flashBack(res, r.error, '/pengaturan');
    rt_id = r.rt_id;
  }

  db.prepare('INSERT INTO users (nama, username, password_hash, role, rt_id, kk_id) VALUES (?,?,?,?,?,?)')
    .run(nama, username, bcrypt.hashSync(password, 10), role, rt_id, kk_id);
  const wilayah = rt_id == null ? 'tingkat RW' : rtKode(rt_id);
  return flashBack(res, 'User "' + username + '" (' + wilayah + ') berhasil dibuat.', '/pengaturan');
};

// POST /pengaturan/users/edit/:id — ubah data akun (aturan RT sama dgn penambahan)
exports.postUserEdit = (req, res) => {
  const u = req.session.user;
  const usr = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!usr) return flashBack(res, 'User tidak ditemukan.', '/pengaturan');
  if (!inRtScope(u, usr.rt_id)) return denyRt(res, 'Anda hanya dapat mengubah akun dari RT Anda sendiri.');
  if (usr.is_super && !u.is_super) return denyRt(res, 'Akun pemilik aplikasi tidak dapat diubah.');
  // Admin tingkat RT tidak boleh mengubah / mempromosikan akun admin (kecuali akun sendiri: nama & username)
  if (!isRwAdmin(u) && usr.role === 'admin' && usr.id !== u.id) {
    return denyRt(res, 'Akun admin hanya dapat diubah oleh pengurus tingkat RW.');
  }

  const nama = String(req.body.nama || '').trim() || usr.nama;
  const username = String(req.body.username || '').trim() || usr.username;
  const diri = usr.id === u.id;
  const bolehRole = isRwAdmin(u) ? ROLES : ROLES_RT;
  // Akun sendiri: hanya nama & username yang boleh diubah (role/RT terkunci)
  const role = diri ? usr.role : (String(req.body.role || '') || usr.role);
  if (!diri && !bolehRole.includes(role)) {
    return flashBack(res, isRwAdmin(u) ? 'Role tidak dikenal.' : 'Admin tingkat RT tidak dapat memberi role admin.', '/pengaturan');
  }

  const dup = db.prepare('SELECT id FROM users WHERE username=? AND id<>?').get(username, usr.id)
    || tenant.usernameTaken(username, { org_id: req.orgId == null ? 1 : req.orgId, user_id: usr.id });
  if (dup) return flashBack(res, 'Username sudah dipakai akun lain.', '/pengaturan');

  let kk_id = usr.kk_id;
  let rt_id = usr.rt_id;
  if (diri) {
    // pertahankan tautan KK & RT
  } else if (role === 'warga') {
    kk_id = parseInt(req.body.kk_id, 10) || null;
    const kk = kk_id ? db.prepare('SELECT id, rt_id FROM kk WHERE id=?').get(kk_id) : null;
    if (!kk) return flashBack(res, 'Akun warga harus ditautkan ke salah satu KK.', '/pengaturan');
    const scope = isRwAdmin(u) ? null : u.rt_id;
    if (scope != null && kk.rt_id != null && Number(kk.rt_id) !== Number(scope)) {
      return flashBack(res, 'KK tersebut bukan milik RT Anda.', '/pengaturan');
    }
    rt_id = kk.rt_id || (scope == null ? null : scope);
  } else {
    kk_id = null;
    const r = resolveRtId(req, u, role);
    if (r.error) return flashBack(res, r.error, '/pengaturan');
    rt_id = r.rt_id;
  }

  db.prepare('UPDATE users SET nama=?, username=?, role=?, rt_id=?, kk_id=? WHERE id=?')
    .run(nama, username, role, rt_id, kk_id, usr.id);
  return flashBack(res, 'User "' + username + '" berhasil diperbarui.', '/pengaturan');
};

// POST /pengaturan/users/reset/:id — reset password
exports.postUserReset = (req, res) => {
  const u = req.session.user;
  const usr = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!usr) return flashBack(res, 'User tidak ditemukan.', '/pengaturan');
  if (!inRtScope(u, usr.rt_id)) return denyRt(res, 'Anda hanya dapat mereset password akun dari RT Anda sendiri.');
  if (usr.is_super && !u.is_super) return denyRt(res, 'Password akun pemilik aplikasi tidak dapat direset.');
  const password = String(req.body.password || '');
  if (password.length < 6) return flashBack(res, 'Password baru minimal 6 karakter.', '/pengaturan');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(password, 10), usr.id);
  return flashBack(res, 'Password user ' + usr.nama + ' berhasil direset.', '/pengaturan');
};

// POST /pengaturan/users/toggle/:id — aktif/nonaktif (tidak boleh akun sendiri)
exports.postUserToggle = (req, res) => {
  const u = req.session.user;
  const usr = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!usr) return flashBack(res, 'User tidak ditemukan.', '/pengaturan');
  if (!inRtScope(u, usr.rt_id)) return denyRt(res, 'Anda hanya dapat mengubah akun dari RT Anda sendiri.');
  if (usr.is_super && !u.is_super) return denyRt(res, 'Akun pemilik aplikasi tidak dapat dinonaktifkan.');
  if (usr.id === u.id) return flashBack(res, 'Tidak dapat menonaktifkan akun sendiri.', '/pengaturan');
  db.prepare('UPDATE users SET aktif=? WHERE id=?').run(usr.aktif ? 0 : 1, usr.id);
  return flashBack(res, 'Akun ' + usr.nama + ' sekarang ' + (usr.aktif ? 'nonaktif' : 'aktif') + '.', '/pengaturan');
};

// POST /pengaturan/users/hapus/:id — tidak boleh hapus diri sendiri / admin terakhir
exports.postUserHapus = (req, res) => {
  const u = req.session.user;
  const usr = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!usr) return flashBack(res, 'User tidak ditemukan.', '/pengaturan');
  if (!inRtScope(u, usr.rt_id)) return denyRt(res, 'Anda hanya dapat menghapus akun dari RT Anda sendiri.');
  if (usr.is_super && !u.is_super) return denyRt(res, 'Akun pemilik aplikasi tidak dapat dihapus.');
  if (!isRwAdmin(u) && usr.role === 'admin') return denyRt(res, 'Akun admin hanya dapat dihapus oleh pengurus tingkat RW.');
  if (usr.id === u.id) return flashBack(res, 'Tidak dapat menghapus akun sendiri.', '/pengaturan');
  if (usr.role === 'admin') {
    const adminAktif = db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin' AND aktif=1").get().c;
    if (adminAktif <= 1) return flashBack(res, 'Tidak dapat menghapus satu-satunya akun admin.', '/pengaturan');
  }
  try {
    db.transaction(() => {
      // Lepas referensi FK sebelum menghapus akun
      db.prepare('UPDATE aduan SET user_id=NULL, replied_by=NULL WHERE user_id=? OR replied_by=?').run(usr.id, usr.id);
      db.prepare('UPDATE pengumuman SET user_id=NULL WHERE user_id=?').run(usr.id);
      db.prepare('UPDATE kas_transaksi SET user_id=NULL WHERE user_id=?').run(usr.id);
      db.prepare('UPDATE iuran_setoran SET user_id=NULL, verifier_id=NULL WHERE user_id=? OR verifier_id=?').run(usr.id, usr.id);
      db.prepare('UPDATE surat_pengajuan SET user_id=NULL, processed_by=NULL WHERE user_id=? OR processed_by=?').run(usr.id, usr.id);
      db.prepare('DELETE FROM users WHERE id=?').run(usr.id);
    })();
  } catch (e) {
    return flashBack(res, 'Gagal menghapus user: ' + e.message, '/pengaturan');
  }
  return flashBack(res, 'User "' + usr.username + '" berhasil dihapus.', '/pengaturan');
};

// POST /pengaturan/wa — simpan konfigurasi notifikasi WhatsApp (Fonnte; global, hanya pengurus RW)
exports.postWa = (req, res) => {
  const u = req.session.user;
  if (!isRwAdmin(u)) return denyRt(res, 'Pengaturan WhatsApp bersifat global — hanya dapat diubah oleh pengurus RW.');
  const enabled = req.body.wa_enabled ? 1 : 0;
  const token = String(req.body.wa_token || '').trim();
  const day = Math.min(28, Math.max(1, parseInt(req.body.wa_reminder_day, 10) || 25));
  if (enabled && !token) return flashBack(res, 'Aktifkan memerlukan Token Fonnte terisi.', '/pengaturan');
  db.prepare('UPDATE settings SET wa_enabled=?, wa_token=?, wa_reminder_day=? WHERE id=1').run(enabled, token, day);
  flashBack(res, enabled ? 'Notifikasi WhatsApp disimpan & AKTIF.' : 'Pengaturan WhatsApp disimpan (nonaktif).', '/pengaturan');
};

// POST /pengaturan/wa-test — kirim pesan tes (hanya pengurus RW, memakai credit Fonnte)
exports.postWaTest = (req, res) => {
  const u = req.session.user;
  if (!isRwAdmin(u)) return denyRt(res, 'Tes kirim WhatsApp hanya dapat dilakukan pengurus RW.');
  const nomor = String(req.body.test_nomor || '').trim();
  wa.kirimTes(nomor).then((r) => {
    flashBack(res, r.ok ? 'Pesan tes terkirim ke ' + nomor + '.' : 'Tes gagal: ' + r.detail, '/pengaturan');
  }).catch((e) => flashBack(res, 'Tes gagal: ' + e.message, '/pengaturan'));
};
