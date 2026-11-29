const router = require('express').Router();
const c = require('../controllers/superadminController');
const { requireSuper } = require('../middleware/auth');

router.use(requireSuper);
router.get('/', c.getIndex);
router.post('/simpan', c.postSimpan);
router.post('/perpanjang', c.postPerpanjang);

module.exports = router;
