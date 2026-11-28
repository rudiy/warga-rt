const router = require('express').Router();
const c = require('../controllers/kkController');
const { requireRole } = require('../middleware/auth');

// Roles: admin, sekretaris
router.use(requireRole('admin', 'sekretaris'));

router.get('/', c.index);
router.get('/tambah', c.formTambah);
router.post('/tambah', c.tambah);
router.get('/edit/:id', c.formEdit);
router.post('/edit/:id', c.edit);
router.post('/hapus/:id', c.hapus);

// Impor massal KK & warga dari CSV/Excel
router.get('/import', c.formImport);
router.get('/import/template', c.importTemplate);
router.get('/import/template-xlsx', c.importTemplateXlsx);
router.post('/import', c.importUpload.single('file'), c.doImport);

module.exports = router;
