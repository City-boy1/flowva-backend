import { Router } from 'express';
import multer from 'multer';
import { templateService } from '../services/template.service.js';
import { delvaCreditService } from '../services/delva-credit.service.js';
import { normalizeCountryCode } from '../config/payments.config.js';
import { z } from 'zod';
import prisma from '../db/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { generalRateLimit } from '../middleware/rateLimiter.js';
import { authenticateDelva } from './delva.routes.js';

const router = Router();
router.use(authenticateDelva);
const templateUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 70 * 1024 * 1024, files: 2 } });


const projectSchema = z.object({
  title: z.string().trim().min(1).max(90),
  payload: z.unknown(),
  thumbnail: z.string().max(1_500_000).optional(),
});

function validProjectPayload(value: unknown): value is Record<string, unknown> & { objects: unknown[] } {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Array.isArray((value as Record<string, unknown>).objects) &&
    ((value as { objects: unknown[] }).objects.length <= 5000) &&
    Buffer.byteLength(JSON.stringify(value), 'utf8') <= 24 * 1024 * 1024;
}

router.get('/me', generalRateLimit, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { id: true, name: true, email: true, role: true, avatarUrl: true, country: true, bio: true, status: true, emailVerified: true, isEarlyAdopter: true, createdAt: true },
    });
    if (!user) throw new AppError('Account not found.', 404);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: user });
  } catch (error) { next(error); }
});

router.get('/credits/packs', generalRateLimit, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { country: true } });
    const defaultCurrency = normalizeCountryCode(user?.country || '') === 'GH' ? 'GHS' : 'USD';
    const currency = String(req.query.currency || defaultCurrency).toUpperCase();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { currency, packs: delvaCreditService.listPacks(currency) } });
  } catch (error) { next(error); }
});

router.post('/credits/checkout', generalRateLimit, async (req, res, next) => {
  try {
    const input = z.object({
      packId: z.string().trim().min(2).max(40),
      currency: z.string().length(3).transform(value => value.toUpperCase()),
    }).parse(req.body);
    const checkout = await delvaCreditService.initialize(req.user!.id, input.packId, input.currency);
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ success: true, data: checkout });
  } catch (error) { next(error); }
});

router.get('/credits/verify/:reference', generalRateLimit, async (req, res, next) => {
  try {
    const result = await delvaCreditService.verify(req.user!.id, req.params.reference);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: result });
  } catch (error) { next(error); }
});

router.get('/credits', generalRateLimit, async (req, res, next) => {
  try {
    const account = await prisma.delvaCreditAccount.upsert({
      where: { userId: req.user!.id },
      create: { userId: req.user!.id, balance: 0 },
      update: {},
      select: { balance: true, updatedAt: true },
    });
    const recentTransactions = await prisma.delvaCreditLedger.findMany({
      where: { userId: req.user!.id },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { type: true, delta: true, balanceAfter: true, createdAt: true },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { balance: account.balance, generationEnabled: process.env.DELVA_GENERATION_ENABLED === 'true', recentTransactions } });
  } catch (error) { next(error); }
});

router.get('/projects', generalRateLimit, async (req, res, next) => {
  try {
    const projects = await prisma.delvaEditorProject.findMany({
      where: { userId: req.user!.id },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, title: true, thumbnail: true, createdAt: true, updatedAt: true },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: projects });
  } catch (error) { next(error); }
});

router.post('/projects', generalRateLimit, async (req, res, next) => {
  try {
    const input = projectSchema.parse(req.body);
    if (!validProjectPayload(input.payload)) throw new AppError('A valid editable Flowva project is required.', 400);
    const project = await prisma.delvaEditorProject.create({
      data: {
        userId: req.user!.id,
        title: input.title,
        payload: input.payload as any,
        thumbnail: input.thumbnail || null,
      },
      select: { id: true, title: true, thumbnail: true, createdAt: true, updatedAt: true },
    });
    res.status(201).json({ success: true, data: project });
  } catch (error) { next(error); }
});

router.get('/projects/:id', generalRateLimit, async (req, res, next) => {
  try {
    const project = await prisma.delvaEditorProject.findFirst({
      where: { id: req.params.id, userId: req.user!.id },
    });
    if (!project) throw new AppError('Editor project not found.', 404);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data: project });
  } catch (error) { next(error); }
});

router.put('/projects/:id', generalRateLimit, async (req, res, next) => {
  try {
    const input = projectSchema.parse(req.body);
    if (!validProjectPayload(input.payload)) throw new AppError('A valid editable Flowva project is required.', 400);
    const owned = await prisma.delvaEditorProject.findFirst({
      where: { id: req.params.id, userId: req.user!.id }, select: { id: true },
    });
    if (!owned) throw new AppError('Editor project not found.', 404);
    const project = await prisma.delvaEditorProject.update({
      where: { id: owned.id },
      data: { title: input.title, payload: input.payload as any, thumbnail: input.thumbnail || null },
      select: { id: true, title: true, thumbnail: true, createdAt: true, updatedAt: true },
    });
    res.json({ success: true, data: project });
  } catch (error) { next(error); }
});

router.delete('/projects/:id', generalRateLimit, async (req, res, next) => {
  try {
    const result = await prisma.delvaEditorProject.deleteMany({
      where: { id: req.params.id, userId: req.user!.id },
    });
    if (!result.count) throw new AppError('Editor project not found.', 404);
    res.json({ success: true });
  } catch (error) { next(error); }
});

router.get('/chats', generalRateLimit, async (req, res, next) => {
  try {
    const chats = await prisma.delvaChat.findMany({
      where: { userId: req.user!.id },
      orderBy: { updatedAt: 'desc' },
      take: 30,
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: chats });
  } catch (error) { next(error); }
});

router.post('/chats', generalRateLimit, async (req, res, next) => {
  try {
    const { title } = z.object({ title: z.string().trim().min(1).max(90) }).parse(req.body);
    const chat = await prisma.delvaChat.create({
      data: { userId: req.user!.id, title },
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    res.status(201).json({ success: true, data: chat });
  } catch (error) { next(error); }
});

router.get('/chats/:id/messages', generalRateLimit, async (req, res, next) => {
  try {
    const chat = await prisma.delvaChat.findFirst({
      where: { id: req.params.id, userId: req.user!.id },
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    if (!chat) throw new AppError('Chat not found.', 404);
    const messages = await prisma.delvaChatMessage.findMany({
      where: { chatId: chat.id },
      orderBy: { createdAt: 'asc' },
      select: { id: true, role: true, content: true, actions: true, createdAt: true },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { chat, messages } });
  } catch (error) { next(error); }
});

router.post('/chats/:id/messages', generalRateLimit, async (req, res, next) => {
  try {
    const input = z.object({
      role: z.enum(['user', 'assistant']),
      content: z.string().trim().min(1).max(2000),
      actions: z.array(z.unknown()).max(3).optional(),
    }).parse(req.body);
    const chat = await prisma.delvaChat.findFirst({
      where: { id: req.params.id, userId: req.user!.id },
      select: { id: true },
    });
    if (!chat) throw new AppError('Chat not found.', 404);
    const message = await prisma.delvaChatMessage.create({
      data: { chatId: chat.id, role: input.role, content: input.content, actions: input.actions as any },
      select: { id: true, role: true, content: true, actions: true, createdAt: true },
    });
    await prisma.delvaChat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } });
    res.status(201).json({ success: true, data: message });
  } catch (error) { next(error); }
});


router.post('/templates/publish', generalRateLimit, templateUpload.fields([
  { name: 'file', maxCount: 1 }, { name: 'thumbnail', maxCount: 1 },
]), async (req, res, next) => {
  try {
    if (!['CREATOR', 'ADMIN'].includes(req.user!.role)) throw new AppError('A creator account is required to publish templates.', 403);
    const schema = z.object({
      title: z.string().trim().min(3).max(150),
      description: z.string().trim().min(10).max(2000),
      category: z.string().trim().min(2).max(60),
      priceLocal: z.preprocess(Number, z.number().min(0.01)),
      priceUSD: z.preprocess(v => v === undefined || v === '' ? undefined : Number(v), z.number().min(0.01).optional()),
      currency: z.string().length(3).default('USD'),
      tags: z.preprocess(v => typeof v === 'string' ? JSON.parse(v) : v, z.array(z.string()).max(10)).default([]),
    });
    const data = schema.parse(req.body);
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const file = files?.file?.[0];
    const thumbnail = files?.thumbnail?.[0];
    if (!file || !thumbnail) throw new AppError('The editable .flowva project and a preview thumbnail are required.', 400);
    if (!file.originalname.toLowerCase().endsWith('.flowva')) throw new AppError('Publish the editable FlowvaCanvas .flowva project, not an MP4 export.', 415);
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(thumbnail.mimetype)) throw new AppError('Thumbnail must be PNG, JPEG or WebP.', 415);
    const template = await templateService.create(req.user!.id, {
      ...data,
      software: ['FlowvaCanvas'],
      fileBuffer: file.buffer,
      fileMime: file.mimetype || 'application/octet-stream',
      fileSizeBytes: file.size,
      originalName: file.originalname,
      thumbnailBuffer: thumbnail.buffer,
      thumbnailMime: thumbnail.mimetype,
      thumbnailSizeBytes: thumbnail.size,
    });
    res.status(201).json({ success: true, data: { id: template.id, title: template.title, status: template.status } });
  } catch (error) { next(error); }
});

export default router;
