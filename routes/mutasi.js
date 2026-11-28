const router = require('express').Router();
const c = require('../controllers/mutasiController');
const { requireRole } = require('../middleware/auth');

// Roles: admin, sekretaris
router.use(requireRole('admin', 'sekretaris'));

router.get('/', c.index);
router.post('/pindah', c.pindah);
router.post('/meninggal', c.meninggal);
router.post('/aktifkan', c.aktifkan);
router.post('/datang', c.datang);

module.exports = router;
