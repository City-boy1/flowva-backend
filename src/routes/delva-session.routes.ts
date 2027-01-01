import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { generalRateLimit } from '../middleware/rateLimiter.js';
import getRedis from '../db/redis.js';

const router = Router();
const exchangeSchema = z.object({ ticket: z.string().min(40).max(100) });

router.post('/session-ticket', authenticate, generalRateLimit, async (req, res, next) => {
  try {
    const secret = process.env.DELVA_SESSION_SECRET;
    if (!secret || secret.length < 32) {
      throw new AppError('DELVA sign-in hand-off is not configured yet.', 503);
    }
    const ticket = randomBytes(32).toString('base64url');
    const record = JSON.stringify({
      id: req.user!.id,
      email: req.user!.email,
      role: req.user!.role,
    });
    await getRedis().set(`flowva:delva:ticket:${ticket}`, record, { ex: 60, nx: true });
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ success: true, data: { ticket, expiresIn: 60 } });
  } catch (error) { next(error); }
});

router.post('/session-exchange', generalRateLimit, async (req, res, next) => {
  try {
    const parsed = exchangeSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError('A valid sign-in ticket is required.', 400);
    const secret = process.env.DELVA_SESSION_SECRET;
    if (!secret || secret.length < 32) {
      throw new AppError('DELVA sign-in hand-off is not configured yet.', 503);
    }

    // GETDEL consumes the random ticket atomically: it cannot be replayed.
    const stored = await getRedis().getdel<string>(`flowva:delva:ticket:${parsed.data.ticket}`);
    if (!stored) throw new AppError('This sign-in link has expired or has already been used. Return to Flowva and open DELVA again.', 401);

    let user: { id: string; email: string; role: string };
    try { user = JSON.parse(stored); }
    catch { throw new AppError('This sign-in link is invalid. Return to Flowva and open DELVA again.', 401); }
    if (!user.id || !user.email || !user.role) throw new AppError('This sign-in link is invalid.', 401);

    const accessToken = jwt.sign(
      { sub: user.id, email: user.email, role: user.role, scope: 'delva' },
      secret,
      { expiresIn: '10m', issuer: 'flowva-backend', audience: 'delva-ai' },
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { accessToken, expiresIn: 600, user: { id: user.id, email: user.email, role: user.role } } });
  } catch (error) { next(error); }
});

export default router;
