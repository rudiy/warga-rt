// Manajemen daftar RT (tenant). Directory-router ini akan dipasang orchestrator
// pada path /rt-admin:  app.use('/rt-admin', require('./routes/rt'));
const router = require('express').Router();
const multer = require('multer');
const c = require('../controllers/rtController');
const { requireAuth, requireAdmin } = require('../middleware/auth');

// Unggah gambar tanda tangan/stempel: memori -> H.saveUpload, gambar saja, maks 2MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!/^image\//.test(file.mimetype || '')) {
      const err = new Error('File tanda tangan/stempel harus berupa gambar (PNG/JPG).');
      err.isUpload = true;
      return cb(err);
    }
    cb(null, true);
  },
});

router.use(requireAuth, requireAdmin);

router.get('/', c.getIndex);
router.post('/tambah', c.postTambah);
router.post('/edit/:id', c.postEdit);
router.post('/aktifkan/:id', c.postToggle);
router.post('/ttd', upload.fields([{ name: 'ttd', maxCount: 1 }, { name: 'stempel', maxCount: 1 }]), c.postTtd);
router.use((err, req, res, next) => {
  let msg = 'Gagal mengunggah gambar, silakan coba lagi.';
  if (err && err.code === 'LIMIT_FILE_SIZE') msg = 'Ukuran gambar maksimal 2MB.';
  else if (err && err.isUpload) msg = err.message;
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect('/rt-admin');
});

module.exports = router;
