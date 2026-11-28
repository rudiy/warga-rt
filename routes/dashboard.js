const router = require('express').Router();
const c = require('../controllers/dashboardController');
const { requireAuth } = require('../middleware/auth');

router.get('/', (req, res) => res.redirect('/dashboard'));
router.get('/dashboard', requireAuth, c.dashboard);

module.exports = router;
