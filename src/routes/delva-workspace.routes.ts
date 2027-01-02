import { Router } from 'express';
import { z } from 'zod';
import prisma from '../db/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { generalRateLimit } from '../middleware/rateLimiter.js';
import { authenticateDelva } from './delva.routes.js';

const router = Router();
router.use(authenticateDelva);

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
      select: { id: true, name: true, email: true, role: true, avatarUrl: true },
    });
    if (!user) throw new AppError('Account not found.', 404);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: user });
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

export default router;
