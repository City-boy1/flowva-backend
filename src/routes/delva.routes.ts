import { Router } from 'express';
import type { Request as ExpressRequest, Response as ExpressResponse, NextFunction } from 'express';
import multer from 'multer';
import { Readable } from 'node:stream';
import jwt from 'jsonwebtoken';
import { verifyAccessToken } from '../utils/jwt.js';
import { AppError } from '../middleware/errorHandler.js';
import { generalRateLimit, uploadRateLimit } from '../middleware/rateLimiter.js';
import getRedis from '../db/redis.js';

const router = Router();
const maxUploadBytes = Number(process.env.DELVA_MAX_UPLOAD_MB || 15) * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxUploadBytes, files: 1, fields: 12, parts: 14 },
  fileFilter(_req, file, callback) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype)) {
      return callback(new AppError('Use a PNG, JPEG or WebP image.', 415));
    }
    callback(null, true);
  },
});

function delvaConfig() {
  const baseUrl = process.env.DELVA_API_BASE_URL?.replace(/\/+$/, '');
  const token = process.env.DELVA_API_TOKEN;
  if (!baseUrl || !token) {
    throw new AppError('DELVA is not configured on the Flowva server yet.', 503);
  }
  return { baseUrl, token };
}

function ensureGenerationEnabled(_req: ExpressRequest, _res: ExpressResponse, next: NextFunction) {
  if (process.env.DELVA_GENERATION_ENABLED !== 'true') {
    return next(new AppError('DELVA generation is not enabled yet. Credits and usage controls must be connected first.', 503));
  }
  next();
}

export function authenticateDelva(req: ExpressRequest, _res: ExpressResponse, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return next(new AppError('Authentication required.', 401));
  const token = header.slice(7);

  // Accept the normal Flowva access token for trusted FlowvaMarket clients.
  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, email: payload.email, role: payload.role };
    return next();
  } catch { /* Try the short-lived, narrowly scoped editor hand-off token. */ }

  const secret = process.env.DELVA_SESSION_SECRET;
  if (!secret || secret.length < 32) return next(new AppError('Invalid or expired DELVA session.', 401));
  try {
    const payload = jwt.verify(token, secret, {
      audience: 'delva-ai',
      issuer: 'flowva-backend',
    }) as jwt.JwtPayload;
    if (payload.scope !== 'delva' || typeof payload.sub !== 'string' ||
        typeof payload.email !== 'string' || typeof payload.role !== 'string') {
      return next(new AppError('Invalid or expired DELVA session.', 401));
    }
    req.user = { id: payload.sub, email: payload.email, role: payload.role };
    next();
  } catch {
    next(new AppError('Invalid or expired DELVA session.', 401));
  }
}

async function callDelva(path: string, init: RequestInit, timeoutMs = 30_000): Promise<globalThis.Response> {
  const { baseUrl, token } = delvaConfig();
  try {
    return await fetch(baseUrl + path, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new AppError('DELVA is temporarily unreachable. Please try again.', 503);
  }
}

async function readDelvaJson(response: globalThis.Response): Promise<any> {
  let payload: any = null;
  try { payload = await response.json(); } catch { /* handled below */ }
  if (!response.ok) {
    const status = response.status >= 500 ? 503 : response.status;
    throw new AppError(
      status >= 500 ? 'DELVA could not process the request. Please try again.' :
        (typeof payload?.error === 'string' ? payload.error : 'DELVA rejected the request.'),
      status,
    );
  }
  return payload;
}

async function assertJobOwner(promptId: string, userId: string): Promise<void> {
  const owner = await getRedis().get<string>(`flowva:delva:job-owner:${promptId}`);
  if (!owner || owner !== userId) throw new AppError('Generation not found.', 404);
}

async function rememberJobOwner(promptId: string, userId: string): Promise<void> {
  await getRedis().set(`flowva:delva:job-owner:${promptId}`, userId, { ex: 86400 });
}

router.use(authenticateDelva);

router.get('/engine/status', generalRateLimit, async (_req, res, next) => {
  try {
    const response = await callDelva('/api/v1/engine/status', { method: 'GET' });
    const status = await readDelvaJson(response);
    res.setHeader('Cache-Control', 'no-store');
    res.json(status);
  } catch (error) { next(error); }
});

router.post('/assistant/chat', generalRateLimit, async (req, res, next) => {
  try {
    const response = await callDelva('/api/v1/assistant/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    });
    const result = await readDelvaJson(response);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result);
  } catch (error) { next(error); }
});

router.post('/assistant/compose', generalRateLimit, async (req, res, next) => {
  try {
    const response = await callDelva('/api/v1/assistant/compose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {}),
    });
    const result = await readDelvaJson(response);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result);
  } catch (error) { next(error); }
});

router.post('/text-to-video', generalRateLimit, ensureGenerationEnabled, async (req, res, next) => {
  try {
    const form = new FormData();
    for (const [key, value] of Object.entries(req.body || {})) {
      if (typeof value === 'string' || typeof value === 'number') form.append(key, String(value));
    }
    const response = await callDelva('/api/v1/generations/text-to-video', { method: 'POST', body: form });
    const job = await readDelvaJson(response);
    if (typeof job?.promptId !== 'string' || !job.promptId) throw new AppError('DELVA returned an invalid job reference.', 502);
    await rememberJobOwner(job.promptId, req.user!.id);
    res.setHeader('Cache-Control', 'no-store');
    res.status(202).json({ success: true, data: job });
  } catch (error) { next(error); }
});

router.post('/image-to-video', uploadRateLimit, ensureGenerationEnabled, upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) throw new AppError('An image is required for Image-to-Video.', 400);
    const form = new FormData();
    for (const [key, value] of Object.entries(req.body || {})) {
      if (typeof value === 'string' || typeof value === 'number') form.append(key, String(value));
    }
    form.append('image', new Blob([req.file.buffer], { type: req.file.mimetype }), req.file.originalname || 'source-image');
    const response = await callDelva('/api/v1/generations/image-to-video', { method: 'POST', body: form });
    const job = await readDelvaJson(response);
    if (typeof job?.promptId !== 'string' || !job.promptId) throw new AppError('DELVA returned an invalid job reference.', 502);
    await rememberJobOwner(job.promptId, req.user!.id);
    res.setHeader('Cache-Control', 'no-store');
    res.status(202).json({ success: true, data: job });
  } catch (error) { next(error); }
});

router.get('/:promptId/video', generalRateLimit, async (req, res, next) => {
  try {
    const promptId = String(req.params.promptId);
    await assertJobOwner(promptId, req.user!.id);
    const response = await callDelva(`/api/v1/generations/${encodeURIComponent(promptId)}/video`, { method: 'GET' }, 120_000);
    if (!response.ok || !response.body) {
      throw new AppError(response.status >= 500 ? 'Generated video is temporarily unavailable.' : 'Generated video was not found.', response.status >= 500 ? 503 : response.status);
    }
    res.status(response.status);
    res.setHeader('Content-Type', response.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    Readable.fromWeb(response.body as any).pipe(res);
  } catch (error) { next(error); }
});

router.get('/:promptId', generalRateLimit, async (req, res, next) => {
  try {
    const promptId = String(req.params.promptId);
    await assertJobOwner(promptId, req.user!.id);
    const response = await callDelva(`/api/v1/generations/${encodeURIComponent(promptId)}`, { method: 'GET' });
    const status = await readDelvaJson(response);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data: status });
  } catch (error) { next(error); }
});

export default router;
