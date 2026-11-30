const router = require('express').Router();
const c = require('../controllers/superadminController');
const { requireSuper } = require('../middleware/auth');

router.use(requireSuper);
router.get('/', c.getIndex);
router.get('/kode-baru', c.getKodeBaru);
router.post('/org/tambah', c.postOrgTambah);
router.post('/org/edit/:id', c.postOrgEdit);
router.post('/org/perpanjang/:id', c.postOrgPerpanjang);
router.post('/org/hapus-batas/:id', c.postOrgHapusBatas);
router.post('/org/hapus/:id', c.postOrgHapus);
router.post('/org/reset/:id', c.postOrgReset);
router.post('/org/masuk/:id', c.postOrgMasuk);
router.post('/org/keluar', c.postOrgKeluar);

module.exports = router;
