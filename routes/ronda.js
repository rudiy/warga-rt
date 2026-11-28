const router = require('express').Router();
const c = require('../controllers/rondaController');
const { requireAuth, requireRole } = require('../middleware/auth');

const pengurusOnly = requireRole('admin', 'sekretaris');

router.use(requireAuth);
router.get('/', c.index);
router.post('/generate', pengurusOnly, c.generate);
router.post('/grup/tambah', pengurusOnly, c.grupTambah);
router.post('/grup/edit/:id', pengurusOnly, c.grupEdit);
router.post('/grup/hapus/:id', pengurusOnly, c.grupHapus);
router.post('/jadwal/edit/:id', pengurusOnly, c.jadwalEdit);
router.post('/log/tambah', c.logTambah);
router.post('/log/hapus/:id', pengurusOnly, c.logHapus);

module.exports = router;
