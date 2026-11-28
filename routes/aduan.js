const router = require('express').Router();
const multer = require('multer');
const c = require('../controllers/aduanController');
const { requireAuth, requirePengurus, requireRole } = require('../middleware/auth');

// Upload foto aduan: memori -> H.saveUpload, gambar saja, maks 4MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!/^image\//.test(file.mimetype || '')) {
      const err = new Error('Foto aduan harus berupa gambar (JPG/PNG/WebP).');
      err.isUpload = true;
      return cb(err);
    }
    cb(null, true);
  },
});

router.use(requireAuth);

router.get('/', c.getIndex);
router.get('/export.csv', requirePengurus, c.exportCsv);
router.post('/pengumuman/tambah', requirePengurus, c.postPengumumanTambah);
router.post('/pengumuman/edit/:id', requirePengurus, c.postPengumumanEdit);
router.post('/pengumuman/hapus/:id', requirePengurus, c.postPengumumanHapus);
router.post('/buat', upload.single('foto'), c.postBuat);
router.post('/reply/:id', requireRole('admin', 'sekretaris', 'bendahara'), c.postReply);
router.post('/hapus/:id', c.postHapus);

// Penanganan error multer (ukuran/jenis file)
router.use((err, req, res, next) => {
  let msg = 'Gagal mengunggah foto, silakan coba lagi.';
  if (err && err.code === 'LIMIT_FILE_SIZE') msg = 'Ukuran foto maksimal 4MB.';
  else if (err && err.isUpload) msg = err.message;
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect('/aduan?tab=aduan');
});

module.exports = router;
