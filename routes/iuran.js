const router = require('express').Router();
const c = require('../controllers/iuranController');
const { requireAuth, requireRole } = require('../middleware/auth');

const pengurus = requireRole('admin', 'bendahara');
const wargaOnly = requireRole('warga');

router.use(requireAuth);

// Halaman utama: matriks utk pengurus (ter-filter RT), tagihan sendiri utk warga
router.get('/', requireRole('admin', 'bendahara', 'warga'), c.index);
router.get('/warga', wargaOnly, (req, res) => c.wargaHome(req, res));

// Pengajuan setoran oleh warga (unggah foto bukti) — hanya KK miliknya
router.post('/setor', wargaOnly, c.upload.single('bukti'), c.setor);

// Master jenis iuran (per RT: pengurus RT hanya RT-nya, pengurus RW memilih RT)
router.get('/master', pengurus, c.master);
router.post('/master/tambah', pengurus, c.masterTambah);
router.post('/master/edit/:id', pengurus, c.masterEdit);
router.post('/master/hapus/:id', pengurus, c.masterHapus);

// Generate tagihan rutin bulanan (KK × jenis iuran rutin milik RT yang sama)
router.post('/generate', pengurus, c.generate);

// Verifikasi setoran (hanya setoran KK dalam RT; penerimaan masuk kas RT tsb)
router.get('/verifikasi', pengurus, c.verifikasi);
router.post('/verifikasi/:id/terima', pengurus, c.terima);
router.post('/verifikasi/:id/tolak', pengurus, c.tolak);

// Tandai lunas tunai oleh pengurus
router.post('/bayar-tunai/:tagihanId', pengurus, c.bayarTunai);

// Cetak kuitansi thermal (pengurus: RT scope; warga: kuitansi KK sendiri)
router.get('/kuitansi/:id', c.kuitansi);

// Kirim pengingat iuran via WhatsApp (manual)
router.post('/pengingat', pengurus, c.pengingat);

// Export matriks CSV
router.get('/export/:tahun.csv', pengurus, c.exportCsv);

// Penanganan error upload multer (ukuran/jenis file)
router.use((err, req, res, next) => {
  const msg = err && err.code === 'LIMIT_FILE_SIZE'
    ? 'Ukuran file bukti maksimal 4 MB.'
    : (err && err.message) || 'Upload gagal.';
  res.setHeader('Set-Cookie', 'rt_flash=' + encodeURIComponent(msg) + '; Path=/');
  res.redirect(req.get('Referer') || '/iuran');
});

module.exports = router;
