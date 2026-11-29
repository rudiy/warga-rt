const router = require('express').Router();
const c = require('../controllers/authController');
const { requireAuth } = require('../middleware/auth');

router.get('/login', c.getLogin);
router.post('/login', c.postLogin);
router.get('/register', c.getRegister);
router.post('/register', c.postRegister);
router.post('/logout', requireAuth, c.logout);
router.get('/ganti-password', requireAuth, c.getGantiPassword);
router.post('/password', requireAuth, c.postPassword);

module.exports = router;
