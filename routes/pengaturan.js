const router = require('express').Router();
const c = require('../controllers/pengaturanController');
const { requireAuth, requireAdmin } = require('../middleware/auth');

router.use(requireAuth, requireAdmin);

router.get('/', c.getIndex);
router.post('/profil', c.postProfil);
router.post('/wa', c.postWa);
router.post('/wa-test', c.postWaTest);
router.post('/users/tambah', c.postUserTambah);
router.post('/users/edit/:id', c.postUserEdit);
router.post('/users/reset/:id', c.postUserReset);
router.post('/users/toggle/:id', c.postUserToggle);
router.post('/users/hapus/:id', c.postUserHapus);

module.exports = router;
