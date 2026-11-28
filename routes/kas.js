const router = require('express').Router();
const c = require('../controllers/kasController');
const { requireAuth, requireRole } = require('../middleware/auth');

// Modul kas: khusus pengurus keuangan (admin & bendahara)
// Seluruh transaksi bersifat per RT — controller membatasi sesuai scope RT pemakai.
router.use(requireAuth, requireRole('admin', 'bendahara'));

router.get('/', c.index);
router.post('/tambah', c.upload.single('bukti'), c.tambah);
router.post('/edit/:id', c.upload.single('bukti'), c.edit);
router.post('/hapus/:id', c.hapus);

router.get('/laporan', c.laporan);
router.get('/laporan.csv', c.laporanCsv);
router.get('/cetak', c.cetak);

// Penanganan error upload multer (ukuran/jenis file)
router.use((err, req, res, next) => {
  const msg = err && err.code === 'LIMIT_FILE_SIZE'
    ? 'Ukuran file nota maksimal 4 MB.'
    : (err && err.message) || 'Upload gagal.';
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect(req.get('Referer') || '/kas');
});

module.exports = router;
