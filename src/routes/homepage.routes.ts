import { Router } from 'express';
import { homepageController } from '../controllers/homepage.controller.js';
import { generalRateLimit } from '../middleware/rateLimiter.js';

const router = Router();
router.get('/', generalRateLimit, homepageController.getHomepage);
router.get('/products', generalRateLimit, homepageController.listProducts);
router.get('/file-types', generalRateLimit, homepageController.getFileTypes);
router.get('/search', generalRateLimit, homepageController.search);
export default router;
