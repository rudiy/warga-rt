const router = require('express').Router();
const c = require('../controllers/wargaController');
const { requireRole } = require('../middleware/auth');

// Bendahara hanya boleh melihat (read-only)
router.use(requireRole('admin', 'sekretaris', 'bendahara'));

router.get('/', c.index);
router.get('/detail/:id', c.detail);

// Tulis (tambah/edit/hapus) khusus admin & sekretaris
const tulis = requireRole('admin', 'sekretaris');
router.get('/tambah', tulis, c.formTambah);
router.post('/tambah', tulis, c.tambah);
router.get('/edit/:id', tulis, c.formEdit);
router.post('/edit/:id', tulis, c.edit);
router.post('/hapus/:id', tulis, c.hapus);

module.exports = router;
