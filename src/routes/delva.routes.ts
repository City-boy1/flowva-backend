import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import prisma from '../db/prisma.js';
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
  const job = await prisma.delvaGenerationJob.findFirst({ where: { promptId, userId }, select: { id: true } });
  if (!job) throw new AppError('Generation not found.', 404);
}

async function rememberJobOwner(promptId: string, userId: string): Promise<void> {
  await getRedis().set(`flowva:delva:job-owner:${promptId}`, userId, { ex: 86400 });
}

const DELVA_GENERATION_COST = 10;
async function reserveGeneration(userId: string, requestKey: string, input: any) {
  const existing = await prisma.delvaGenerationJob.findUnique({ where: { requestKey } });
  if (existing) {
    if (existing.userId !== userId) throw new AppError('Generation request key already used.', 409);
    return { job: existing, reused: true };
  }
  const account = await prisma.delvaCreditAccount.upsert({ where: { userId }, create: { userId, balance: 0 }, update: {} });
  return prisma.$transaction(async tx => {
    const debit = await tx.delvaCreditAccount.updateMany({
      where: { userId, balance: { gte: DELVA_GENERATION_COST } },
      data: { balance: { decrement: DELVA_GENERATION_COST } },
    });
    if (debit.count !== 1) throw new AppError(`You need ${DELVA_GENERATION_COST} DELVA credits. No credits were deducted.`, 402);
    const updated = await tx.delvaCreditAccount.findUniqueOrThrow({ where: { userId } });
    await tx.delvaCreditLedger.create({ data: {
      userId, accountId: account.id, type: 'GENERATION_CHARGE', delta: -DELVA_GENERATION_COST,
      balanceAfter: updated.balance, reference: `delva:charge:${requestKey}`,
      metadata: { mode: input.mode, style: input.style },
    } });
    const job = await tx.delvaGenerationJob.create({ data: {
      userId, requestKey, mode: input.mode, style: input.style, prompt: input.prompt,
      duration: input.duration, aspectRatio: input.aspectRatio, costCredits: DELVA_GENERATION_COST,
      settings: input.settings, status: 'SUBMITTING',
    } });
    return { job, reused: false };
  });
}
async function refundGeneration(jobId: string, reason: string) {
  await prisma.$transaction(async tx => {
    const job = await tx.delvaGenerationJob.findUnique({ where: { id: jobId } });
    if (!job || job.status === 'FAILED' || job.status === 'COMPLETED') return;
    const account = await tx.delvaCreditAccount.findUnique({ where: { userId: job.userId } });
    if (!account) throw new AppError('DELVA credit account is unavailable for refund.', 500);
    const reference = `delva:refund:${job.requestKey}`;
    const existing = await tx.delvaCreditLedger.findUnique({ where: { reference } });
    if (!existing) {
      await tx.delvaCreditLedger.create({ data: {
        userId: job.userId, accountId: account.id, type: 'GENERATION_REFUND',
        delta: job.costCredits, balanceAfter: account.balance + job.costCredits,
        reference, metadata: { promptId: job.promptId, reason: reason.slice(0, 500) },
      } });
      await tx.delvaCreditAccount.update({ where: { userId: job.userId }, data: { balance: { increment: job.costCredits } } });
    }
    await tx.delvaGenerationJob.update({ where: { id: job.id }, data: { status: 'FAILED', errorMessage: reason.slice(0, 1000) } });
  });
}
async function submitGenerationWithCredits(req: ExpressRequest, input: any, submit: () => Promise<any>) {
  const key = req.header('Idempotency-Key');
  const requestKey = key && /^[a-zA-Z0-9._:-]{8,120}$/.test(key) ? key : randomUUID();
  const reservation = await reserveGeneration(req.user!.id, requestKey, input);
  if (reservation.reused) {
    if (reservation.job.promptId) return { promptId: reservation.job.promptId, mode: reservation.job.mode, status: reservation.job.status.toLowerCase(), reused: true };
    throw new AppError('This request is already being submitted. Check recent generations shortly.', 409);
  }
  try {
    const result = await submit();
    await prisma.delvaGenerationJob.update({ where: { id: reservation.job.id }, data: { promptId: result.promptId, status: 'QUEUED' } });
    await rememberJobOwner(result.promptId, req.user!.id);
    return { ...result, costCredits: DELVA_GENERATION_COST };
  } catch (error) {
    await refundGeneration(reservation.job.id, error instanceof Error ? error.message : 'Generation submission failed.');
    throw error;
  }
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
    const input = { mode: 't2v', style: String(req.body?.style || '2D'), prompt: String(req.body?.prompt || ''), duration: String(req.body?.duration || '5 seconds'), aspectRatio: String(req.body?.aspectRatio || '16:9'), settings: Object.fromEntries(['width','height','frames','steps','fps'].map(key => [key, Number(req.body?.[key])]).filter(([,v]) => Number.isFinite(v))) };
    const job = await submitGenerationWithCredits(req, input, async () => {
      const response = await callDelva('/api/v1/generations/text-to-video', { method: 'POST', body: form });
      const result = await readDelvaJson(response);
      if (typeof result?.promptId !== 'string' || !result.promptId) throw new AppError('DELVA returned an invalid job reference.', 502);
      return result;
    });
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
    const input = { mode: 'i2v', style: String(req.body?.style || '2D'), prompt: String(req.body?.prompt || ''), duration: String(req.body?.duration || '5 seconds'), aspectRatio: String(req.body?.aspectRatio || '16:9'), settings: Object.fromEntries(['width','height','frames','steps','fps'].map(key => [key, Number(req.body?.[key])]).filter(([,v]) => Number.isFinite(v))) };
    const job = await submitGenerationWithCredits(req, input, async () => {
      const response = await callDelva('/api/v1/generations/image-to-video', { method: 'POST', body: form });
      const result = await readDelvaJson(response);
      if (typeof result?.promptId !== 'string' || !result.promptId) throw new AppError('DELVA returned an invalid job reference.', 502);
      return result;
    });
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
    const savedJob = await prisma.delvaGenerationJob.findFirst({ where: { promptId, userId: req.user!.id } });
    if (!savedJob) throw new AppError('Generation not found.', 404);
    if (status.status === 'failed') await refundGeneration(savedJob.id, status.message || 'Wan 2.2 generation failed.');
    else if (status.status === 'completed' && savedJob.status !== 'COMPLETED') await prisma.delvaGenerationJob.update({ where: { id: savedJob.id }, data: { status: 'COMPLETED' } });
    else if (status.status === 'processing' && savedJob.status !== 'PROCESSING') await prisma.delvaGenerationJob.update({ where: { id: savedJob.id }, data: { status: 'PROCESSING' } });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data: status });
  } catch (error) { next(error); }
});

export default router;
