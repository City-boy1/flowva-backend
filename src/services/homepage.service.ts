import prisma from '../db/prisma.js';
import { Template } from '../models/template.model.js';

const MARKET_CATEGORIES = [
  { key: 'templates', label: 'Templates', description: 'Pitch decks, portfolios, social & brand kits for FlowvaCanvas.', match: ['template', 'pitch', 'portfolio', 'social', 'brand', 'flyer', 'logo'] },
  { key: 'animations', label: '2D Animations', description: 'Ready-to-use motion graphics, explainers & loops.', match: ['animation', 'motion', 'explainer', 'video'] },
  { key: 'whiteboard', label: 'Whiteboard Videos', description: 'Hand-drawn stories that explain any idea clearly.', match: ['whiteboard', 'hand-drawn', 'white board'] },
];

function categoryMatch(category: string, tags: string[], keys: string[]) {
  const haystack = [category, ...tags].join(' ').toLowerCase();
  return keys.some(key => haystack.includes(key));
}

export const homepageService = {
  async getHomepage() {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [newThisWeek, creatorCount, verifiedCreators, recentCreators, ratingAgg, recentTemplates, approvedCount] = await Promise.all([
      Template.countDocuments({ status: 'APPROVED', createdAt: { $gte: since } }),
      prisma.user.count({ where: { role: 'CREATOR', status: 'ACTIVE' } }),
      prisma.user.count({ where: { role: 'CREATOR', status: 'ACTIVE', isCreatorVerified: true } }),
      prisma.user.findMany({
        where: { role: 'CREATOR', status: 'ACTIVE', avatarUrl: { not: null } },
        select: { id: true, name: true, avatarUrl: true },
        orderBy: { createdAt: 'asc' }, take: 4,
      }),
      prisma.templateRating.aggregate({ _avg: { score: true }, _count: { _all: true } }),
      Template.find({ status: 'APPROVED' }).sort({ createdAt: -1 }).limit(8).lean(),
      Template.countDocuments({ status: 'APPROVED' }),
    ]);

    const creatorIds = [...new Set(recentTemplates.map((t: any) => String(t.creatorId)))];
    const creators = creatorIds.length ? await prisma.user.findMany({
      where: { id: { in: creatorIds } }, select: { id: true, name: true, avatarUrl: true },
    }) : [];
    const creatorMap = new Map(creators.map(c => [c.id, c]));
    const templateIds = recentTemplates.map((t: any) => String(t._id));
    const [likeRows, ratingRows] = await Promise.all([
      templateIds.length ? prisma.favourite.groupBy({ by: ['templateId'], where: { templateId: { in: templateIds } }, _count: { _all: true } }) : [],
      templateIds.length ? prisma.templateRating.groupBy({ by: ['mongoTemplateId'], where: { mongoTemplateId: { in: templateIds } }, _avg: { score: true }, _count: { _all: true } }) : [],
    ]);
    const likeMap = new Map(likeRows.map(row => [row.templateId, row._count._all]));
    const ratingMap = new Map(ratingRows.map(row => [row.mongoTemplateId, { average: row._avg.score, count: row._count._all }]));

    const categoryDocs = await Template.find({ status: 'APPROVED' }).select('category tags priceLocal currency creatorCountry').lean();
    const categoryStats = MARKET_CATEGORIES.map(category => {
      const matching = categoryDocs.filter((doc: any) => categoryMatch(doc.category, doc.tags ?? [], category.match));
      const ghPrices = matching.filter((doc: any) => doc.currency === 'GHS').map((doc: any) => Number(doc.priceLocal)).filter(Number.isFinite);
      return { key: category.key, name: category.label, description: category.description, count: matching.length,
        minimumPrice: ghPrices.length ? Math.min(...ghPrices) : null, currency: 'GHS' };
    });

    return {
      stats: {
        newThisWeek, templates: approvedCount, creators: creatorCount, verifiedCreators,
        averageRating: ratingAgg._avg.score ?? null, ratingCount: ratingAgg._count._all,
        creatorAvatars: recentCreators,
      },
      categories: categoryStats,
      products: recentTemplates.map((t: any) => ({
        id: String(t._id), title: t.title, thumbnailUrl: t.previewUrl ?? null,
        previewUrl: t.previewUrl ?? null, previewVideoUrl: t.previewVideoUrl ?? null,
        price: t.priceLocal, currency: t.currency, creator: creatorMap.get(String(t.creatorId)) ?? null,
        salesCount: t.salesCount ?? 0, likesCount: likeMap.get(String(t._id)) ?? 0,
        rating: ratingMap.get(String(t._id))?.average ?? null, ratingCount: ratingMap.get(String(t._id))?.count ?? 0,
        createdAt: t.createdAt, category: t.category, fileType: t.fileType,
      })),
      generatedAt: new Date().toISOString(),
    };
  },

  async getFileTypes(category?: string) {
    return prisma.fileType.findMany({
      where: { active: true, ...(category && category !== 'All' ? { category } : {}) },
      orderBy: { sortOrder: 'asc' },
      select: { extension: true, name: true, category: true, iconUrl: true, iconKey: true },
    });
  },

  async listProducts(limit = 24) {
    const docs = await Template.find({ status: 'APPROVED' }).sort({ createdAt: -1 })
      .limit(Math.min(Math.max(limit, 1), 50)).lean();
    const creatorIds = [...new Set(docs.map((t: any) => String(t.creatorId)))];
    const creators = creatorIds.length ? await prisma.user.findMany({
      where: { id: { in: creatorIds } }, select: { id: true, name: true, avatarUrl: true },
    }) : [];
    const creatorMap = new Map(creators.map(c => [c.id, c]));
    return docs.map((t: any) => ({
      id: String(t._id), title: t.title, thumbnailUrl: t.previewUrl ?? null,
      previewUrl: t.previewUrl ?? null, previewVideoUrl: t.previewVideoUrl ?? null,
      price: t.priceLocal, currency: t.currency, creator: creatorMap.get(String(t.creatorId)) ?? null,
      salesCount: t.salesCount ?? 0, rating: t.rating ?? null, ratingCount: t.ratingCount ?? 0,
      createdAt: t.createdAt, category: t.category, fileType: t.fileType,
    }));
  },

  async searchTemplates(query: string, limit = 24, category?: string) {
    const safeQuery = query.trim();
    const selectedCategory = category
      ? MARKET_CATEGORIES.find(item => item.key === category.toLowerCase() || item.label.toLowerCase() === category.toLowerCase())
      : undefined;
    if (!safeQuery && !selectedCategory) return [];

    const clauses: any[] = [{ status: 'APPROVED' }];
    if (safeQuery) clauses.push({ $text: { $search: safeQuery } });
    if (selectedCategory) {
      const patterns = selectedCategory.match.map(term => new RegExp(term, 'i'));
      clauses.push({ $or: [{ category: { $in: patterns } }, { tags: { $in: patterns } }] });
    }
    const filter = clauses.length === 1 ? clauses[0] : { $and: clauses };
    let queryBuilder = Template.find(filter);
    queryBuilder = safeQuery
      ? queryBuilder.sort({ score: { $meta: 'textScore' }, createdAt: -1 })
      : queryBuilder.sort({ createdAt: -1 });
    const docs = await queryBuilder.limit(Math.min(Math.max(limit, 1), 50)).lean();
    const creatorIds = [...new Set(docs.map((t: any) => String(t.creatorId)))];
    const creators = creatorIds.length ? await prisma.user.findMany({
      where: { id: { in: creatorIds } }, select: { id: true, name: true, avatarUrl: true },
    }) : [];
    const creatorMap = new Map(creators.map(c => [c.id, c]));
    return docs.map((t: any) => ({
      id: String(t._id), title: t.title, thumbnailUrl: t.previewUrl ?? null,
      previewUrl: t.previewUrl ?? null, previewVideoUrl: t.previewVideoUrl ?? null,
      price: t.priceLocal, currency: t.currency, creator: creatorMap.get(String(t.creatorId)) ?? null,
      salesCount: t.salesCount ?? 0, rating: t.rating ?? null, category: t.category,
    }));
  }
};
