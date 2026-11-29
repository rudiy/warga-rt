// Middleware autentikasi & Role-Based Access Control
const H = require('../utils/helpers');

function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  return res.redirect('/login');
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.session || !req.session.user) return res.redirect('/login');
    if (roles.includes(req.session.user.role)) return next();
    res.status(403);
    return res.render('error', { title: 'Akses Ditolak', message: 'Anda tidak memiliki hak akses untuk halaman ini.' });
  };
}

// Pengurus = admin, bendahara, atau sekretaris
const requirePengurus = requireRole('admin', 'bendahara', 'sekretaris');
const requireAdmin = requireRole('admin');

// Warga hanya boleh melihat data miliknya sendiri
function requireOwnKk(req, res, next) {
  const u = req.session.user;
  if (u && u.role === 'warga' && req.params.kkId && String(req.params.kkId) !== String(u.kk_id)) {
    res.status(403);
    return res.render('error', { title: 'Akses Ditolak', message: 'Anda hanya dapat mengakses data keluarga Anda sendiri.' });
  }
  next();
}

// Hanya pemilik aplikasi (superadmin)
function requireSuper(req, res, next) {
  const u = req.session && req.session.user;
  if (!u) return res.redirect('/login');
  if (u.is_super) return next();
  res.status(403);
  return res.render('error', { title: 'Akses Ditolak', message: 'Halaman ini hanya dapat dibuka oleh pemilik aplikasi (super admin).' });
}

// Semua halaman diblokir bila masa langganan pelanggan habis (superadmin & logout tetap boleh)
function cekLangganan(req, res, next) {
  const u = req.session && req.session.user;
  if (!u || u.is_super || req.path === '/logout') return next();
  const tenant = require('../utils/tenant');
  const orgId = u.org_id == null ? 1 : Number(u.org_id);
  const st = tenant.langgananStatus(orgId);
  if (!st.aktif) {
    const db = require('../config/db');
    const s = db.prepare('SELECT nama_rw, nama_rt, telp, email FROM settings WHERE id=1').get() || {};
    res.status(403);
    return res.render('langganan/habis', {
      title: 'Langganan Berakhir',
      langganan: { habis: true, nonaktif: !!st.nonaktif, sampai: st.sampai, sisa: st.sisa, catatan: st.org && st.org.langganan_catatan },
      org: Object.assign({}, s, { nama: st.org && st.org.nama }),
    });
  }
  next();
}

module.exports = { requireAuth, requireRole, requirePengurus, requireAdmin, requireOwnKk, requireSuper, cekLangganan };
