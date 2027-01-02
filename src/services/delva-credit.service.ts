import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import prisma from '../db/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { paystackClient } from '../utils/paystack.client.js';
import { skrillClient } from '../utils/skrill.client.js';
import { isPaystackCurrency, isSkrillCurrency, resolveCheckoutProvider, toSubunit } from '../config/payments.config.js';

const packSchema = z.object({
  id: z.string().trim().min(2).max(40),
  credits: z.number().int().positive().max(100000),
  prices: z.record(z.string().length(3), z.number().positive()),
});

function configuredPacks() {
  try {
    const parsed = JSON.parse(process.env.DELVA_CREDIT_PACKS_JSON || '[]');
    return z.array(packSchema).max(20).parse(parsed);
  } catch {
    return [];
  }
}

async function settlePurchase(purchaseId: string) {
  return prisma.$transaction(async (tx) => {
    const purchase = await tx.delvaCreditPurchase.findUnique({ where: { id: purchaseId } });
    if (!purchase) throw new AppError('Credit purchase not found.', 404);
    if (purchase.status === 'SUCCESS') return purchase;
    const updated = await tx.delvaCreditPurchase.updateMany({
      where: { id: purchase.id, status: 'PENDING' },
      data: { status: 'SUCCESS' },
    });
    if (!updated.count) return tx.delvaCreditPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
    const account = await tx.delvaCreditAccount.upsert({
      where: { userId: purchase.userId },
      create: { userId: purchase.userId, balance: 0 },
      update: {},
    });
    const next = await tx.delvaCreditAccount.update({
      where: { userId: purchase.userId },
      data: { balance: { increment: purchase.credits } },
    });
    await tx.delvaCreditLedger.create({
      data: {
        userId: purchase.userId, accountId: account.id, type: 'CREDIT_PURCHASE',
        delta: purchase.credits, balanceAfter: next.balance,
        reference: `delva:purchase:${purchase.id}`,
        metadata: { provider: purchase.provider, packId: purchase.packId, providerReference: purchase.reference, amount: Number(purchase.amount), currency: purchase.currency },
      },
    });
    return tx.delvaCreditPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  });
}

export const delvaCreditService = {
  listPacks(currency?: string) {
    const packs = configuredPacks();
    return packs.flatMap((pack) => {
      const selectedCurrency = (currency || 'USD').toUpperCase();
      const amount = pack.prices[selectedCurrency];
      return amount ? [{ id: pack.id, credits: pack.credits, amount, currency: selectedCurrency }] : [];
    });
  },

  async initialize(userId: string, packId: string, currency: string) {
    const pack = configuredPacks().find((item) => item.id === packId);
    if (!pack) throw new AppError('This credit pack is not configured yet.', 404);
    const selectedCurrency = currency.toUpperCase();
    const amount = pack.prices[selectedCurrency];
    if (!amount) throw new AppError('This credit pack is not priced in the selected currency.', 400);
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, country: true } });
    if (!user) throw new AppError('Account not found.', 404);
    const provider = resolveCheckoutProvider(user.country);
    if (provider === 'PAYSTACK' && !isPaystackCurrency(selectedCurrency)) throw new AppError('Paystack does not support this currency for your checkout region.', 400);
    if (provider === 'SKRILL' && !isSkrillCurrency(selectedCurrency)) throw new AppError('Skrill does not support this currency for your checkout region.', 400);
    const reference = `DVC_${randomUUID().replace(/-/g, '').slice(0, 24).toUpperCase()}`;
    const purchase = await prisma.delvaCreditPurchase.create({
      data: { userId, provider, reference, packId, credits: pack.credits, amount, currency: selectedCurrency },
    });
    const callbackUrl = process.env.DELVA_CREDIT_CALLBACK_URL || 'https://flowvamarket.com/payment-callback.html';
    const returnUrl = new URL(callbackUrl);
    returnUrl.searchParams.set('type', 'delva_credits');
    returnUrl.searchParams.set('reference', reference);
    try {
      let authorizationUrl: string;
      if (provider === 'PAYSTACK') {
        const init = await paystackClient.initializeTransaction({
          email: user.email,
          amount: toSubunit(amount, selectedCurrency),
          currency: selectedCurrency,
          reference,
          callback_url: returnUrl.toString(),
          metadata: { type: 'DELVA_CREDIT_PURCHASE', purchaseId: purchase.id, userId, packId, credits: pack.credits },
        });
        if (!init?.authorization_url) throw new AppError('Could not create credit checkout.', 502);
        authorizationUrl = init.authorization_url;
      } else {
        const init = skrillClient.buildCheckoutUrl({
          transactionId: reference,
          amount,
          currency: selectedCurrency,
          buyerEmail: user.email,
          returnUrl: returnUrl.toString(),
          cancelUrl: returnUrl.toString(),
          statusUrl: `${process.env.BACKEND_URL}/api/payments/webhook/skrill`,
          description: `Flowva DELVA ${pack.credits} credit pack`,
        });
        authorizationUrl = init.authorizationUrl;
      }
      await prisma.delvaCreditPurchase.update({ where: { id: purchase.id }, data: { checkoutUrl: authorizationUrl } });
      return { reference, authorizationUrl, provider, credits: pack.credits, amount, currency: selectedCurrency };
    } catch (error) {
      await prisma.delvaCreditPurchase.update({ where: { id: purchase.id }, data: { status: 'FAILED' } });
      throw error;
    }
  },

  async verify(userId: string, reference: string) {
    const purchase = await prisma.delvaCreditPurchase.findFirst({ where: { userId, reference } });
    if (!purchase) throw new AppError('Credit purchase not found.', 404);
    if (purchase.status === 'SUCCESS') return { verified: true, status: 'SUCCESS', credits: purchase.credits };
    if (purchase.provider === 'PAYSTACK') {
      const result = await paystackClient.verifyTransaction(reference);
      if (result?.status === 'success') {
        if (result.currency !== purchase.currency || Number(result.amount) !== toSubunit(Number(purchase.amount), purchase.currency)) {
          throw new AppError('Payment amount or currency did not match this credit purchase.', 409);
        }
        await settlePurchase(purchase.id);
        return { verified: true, status: 'SUCCESS', credits: purchase.credits };
      }
    }
    const current = await prisma.delvaCreditPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
    return { verified: current.status === 'SUCCESS', status: current.status, credits: current.credits };
  },

  async settleWebhook(reference: string, provider: 'PAYSTACK' | 'SKRILL', amount: number, currency: string) {
    const purchase = await prisma.delvaCreditPurchase.findUnique({ where: { reference } });
    if (!purchase || purchase.provider !== provider) return false;
    if (purchase.currency !== currency.toUpperCase() || Math.abs(Number(purchase.amount) - amount) > 0.01) {
      throw new AppError('Credit purchase payment amount or currency mismatch.', 409);
    }
    await settlePurchase(purchase.id);
    return true;
  },
};
