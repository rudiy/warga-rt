const router = require('express').Router();
const c = require('../controllers/asetController');
const { requireAuth, requirePengurus, requireRole } = require('../middleware/auth');

router.use(requireAuth);

router.get('/', c.getIndex);
router.get('/export.csv', requirePengurus, c.exportCsv);
router.post('/tambah', requireRole('admin', 'sekretaris'), c.postTambah);
router.post('/edit/:id', requireRole('admin', 'sekretaris'), c.postEdit);
router.post('/hapus/:id', requireRole('admin', 'sekretaris'), c.postHapus);
router.post('/pinjam', c.postPinjam);
router.post('/kembali/:id', requirePengurus, c.postKembali);

module.exports = router;
