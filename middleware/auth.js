// Middleware autentikasi & Role-Based Access Control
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

module.exports = { requireAuth, requireRole, requirePengurus, requireAdmin, requireOwnKk };
