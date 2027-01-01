import type { Request, Response } from 'express';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { homepageService } from '../services/homepage.service.js';

export const homepageController = {
  getHomepage: asyncHandler(async (_req: Request, res: Response) => {
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=120');
    res.json({ success: true, data: await homepageService.getHomepage() });
  }),
  listProducts: asyncHandler(async (req: Request, res: Response) => {
    const products = await homepageService.listProducts(Number(req.query.limit) || 24);
    res.json({ success: true, products });
  }),
  getFileTypes: asyncHandler(async (req: Request, res: Response) => {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    res.json({ success: true, fileTypes: await homepageService.getFileTypes(category) });
  }),
  search: asyncHandler(async (req: Request, res: Response) => {
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    if (!query.trim() && !category) {
      res.json({ success: true, products: [] });
      return;
    }
    const products = await homepageService.searchTemplates(query, Number(req.query.limit) || 24, category);
    res.json({ success: true, products });
  }),
};
