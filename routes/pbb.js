const router = require('express').Router();
const c = require('../controllers/pbbController');
const { requireRole } = require('../middleware/auth');

// Pemantauan PBB: pengurus RW/RT + bendahara. Warga hanya halaman tagihannya sendiri.
const pengurus = requireRole('admin', 'bendahara');
const wargaOnly = requireRole('warga');

// GET /pbb : matriks pengurus, daftar milik sendiri untuk warga
router.get('/', requireRole('admin', 'bendahara', 'warga'), c.index);

// Sisi warga
router.get('/warga', wargaOnly, c.wargaHome);
router.post('/konfirmasi', wargaOnly, c.upload.single('bukti'), c.konfirmasi);
router.post('/konfirmasi/batal', wargaOnly, c.batalKonfirmasi);

// Data SPPT (pengurus)
router.post('/tambah', pengurus, c.upload.single('bukti'), c.tambah);
router.post('/edit/:id', pengurus, c.upload.single('bukti'), c.edit);
router.post('/hapus/:id', pengurus, c.hapus);
router.post('/status/:id', pengurus, c.ubahStatus);

// Verifikasi klaim "sudah bayar" dari warga (opsional, pengurus tetap boleh mengoreksi manual)
router.post('/terima/:id', pengurus, c.terimaKlaim);
router.post('/tolak/:id', pengurus, c.tolakKlaim);

// Impor daftar SPPT dari Excel/CSV
router.get('/impor', pengurus, c.formImport);
router.get('/impor/template', pengurus, c.importTemplate);
router.get('/impor/template-xlsx', pengurus, c.importTemplateXlsx);
router.post('/impor', pengurus, c.importUpload.single('file'), c.doImport);

// Export & pengingat
router.get('/export/:tahun.csv', pengurus, c.exportCsv);
router.post('/pengingat', pengurus, c.pengingat);

// Error upload (ukuran/jenis file) — pola sama seperti routes/iuran.js
router.use((err, req, res, next) => {
  const msg = err && err.code === 'LIMIT_FILE_SIZE'
    ? 'Ukuran file maksimal 4 MB.'
    : (err && err.message) || 'Upload gagal.';
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect(req.get('Referer') || '/pbb');
});

module.exports = router;
