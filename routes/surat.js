const router = require('express').Router();
const c = require('../controllers/suratController');
const { requireAuth, requireRole } = require('../middleware/auth');

router.use(requireAuth);
router.get('/', c.index);
router.get('/ajukan', c.getAjukan);
router.post('/ajukan', c.postAjukan);
router.post('/status/:id', requireRole('admin', 'sekretaris'), c.postStatus);
router.get('/detail/:id', c.detail);
router.get('/cetak/:id', c.cetak);

module.exports = router;
