import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient, Prisma } from '@prisma/client';
import multer from 'multer';
import { z } from 'zod';

const prisma = new PrismaClient();
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 5 } });
const secret = process.env.SESSION_SECRET ?? '';
const cookieName = 'rota_session';
type CrmRole = 'ADMIN' | 'SALES' | 'ACCOUNTING' | 'PROCUREMENT' | 'PRODUCTION';
type Session = { tenantId: string; email: string; role: CrmRole; exp: number };
type AuthedRequest = Request & { session: Session };
const safe = (a: string, b: string) => { const left = Buffer.from(a); const right = Buffer.from(b); return left.length === right.length && timingSafeEqual(left, right); };
function sign(data: string) { return createHmac('sha256', secret).update(data).digest('base64url'); }
function serializeSession(payload: Session) { const raw = Buffer.from(JSON.stringify(payload)).toString('base64url'); return `${raw}.${sign(raw)}`; }
function readSession(req: Request): Session | null {
  const cookie = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  if (!cookie) return null;
  const [raw, signature] = cookie.split('.');
  if (!raw || !signature || !safe(sign(raw), signature)) return null;
  try { const value = JSON.parse(Buffer.from(raw, 'base64url').toString()) as Session; return value.exp > Date.now() ? value : null; } catch { return null; }
}
const asyncRoute = (fn: (req: AuthedRequest, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req as AuthedRequest, res)).catch(next);
const paramId = (req: Request) => Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
const requireAuth = (req: Request, res: Response, next: NextFunction) => {
  const session = readSession(req);
  if (!session) { res.status(401).json({ error: 'Oturumunuz sona erdi. Lütfen yeniden giriş yapın.' }); return; }
  (req as AuthedRequest).session = session; next();
};
const requireSales = (req: Request, res: Response, next: NextFunction) => {
  requireAuth(req, res, () => {
    const role = (req as AuthedRequest).session.role;
    if (role !== 'SALES' && role !== 'ADMIN') { res.status(403).json({ error: 'Bu satış ekranı için yetkiniz yok.' }); return; }
    next();
  });
};
const requireStaff = (req: Request, res: Response, next: NextFunction) => {
  requireAuth(req, res, () => {
    if ((req as AuthedRequest).session.role === 'SALES') { res.status(403).json({ error: 'Görev ekranı satış rolü için kullanılamaz.' }); return; }
    next();
  });
};
const statusValues = ['TAKIP_EDILI', 'ILERI_TARIHLI', 'OLUMLU', 'OLUMSUZ'] as const;
const products = ['Konteyner', 'Prefabrik Konut', 'Hafif Çelik', 'Şantiye Yapısı', 'Şehir Mobilyası', 'Özel Proje', 'Diğer'];
const sources = ['PHONE', 'WHATSAPP', 'WEBSITE', 'SOCIAL_MEDIA', 'REFERRAL', 'IN_PERSON'] as const;
const channelValues = ['INBOUND_CALL', 'OUTBOUND_CALL', 'WHATSAPP', 'OFFICE_VISIT', 'FIELD_VISIT'] as const;
const requiredString = (max: number) => z.string().trim().min(1, 'Bu alanı doldurun.').max(max);
const optionalString = (max: number) => z.string().trim().max(max).optional().nullable().transform(v => v || null);
const dateValue = z.string().datetime({ offset: true });
const customerBody = z.object({ type: z.enum(['PERSON', 'COMPANY']).default('PERSON'), name: requiredString(160), contactPerson: optionalString(120), phone: requiredString(40), alternatePhone: optionalString(40), email: z.union([z.string().email().max(180), z.literal('')]).optional().transform(v => v || null), city: optionalString(100), district: optionalString(100), source: z.enum(sources).default('PHONE'), productGroup: z.enum(products).optional().nullable(), needSummary: optionalString(2000), firstNote: optionalString(3000), firstCallAt: dateValue.optional().nullable(), firstCallNote: optionalString(1000) }).superRefine((x, ctx) => { if (x.type === 'COMPANY' && !x.contactPerson) ctx.addIssue({ code: 'custom', path: ['contactPerson'], message: 'Firma müşterilerinde ilgili kişi zorunludur.' }); });
const errorFor = (res: Response, issues: { path: PropertyKey[]; message: string }[]) => res.status(400).json({ error: issues.map(i => i.message).join(' ') || 'Girdi bilgilerini kontrol edin.', issues });
const tenantPromise = (async () => {
  const tenantName = process.env.CRM_TENANT_NAME?.trim() || 'Yerel Çalışma Alanı';
  let tenant = await prisma.tenant.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!tenant) tenant = await prisma.tenant.create({ data: { name: tenantName } });
  const email = process.env.CRM_USER_EMAIL?.trim().toLowerCase();
  const configuredRole = ['ADMIN', 'SALES', 'ACCOUNTING', 'PROCUREMENT', 'PRODUCTION'].includes(process.env.CRM_USER_ROLE ?? '') ? process.env.CRM_USER_ROLE as CrmRole : 'SALES';
  if (email) await prisma.user.upsert({ where: { tenantId_email: { tenantId: tenant.id, email } }, update: { role: configuredRole }, create: { tenantId: tenant.id, email, role: configuredRole } });
  return tenant;
})();

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.post('/api/auth/login', async (req, res, next) => {
  try {
    const body = z.object({ email: z.string().email().max(180), password: z.string().min(1).max(500) }).safeParse(req.body);
    if (!body.success) return errorFor(res, body.error.issues);
    const configuredEmail = process.env.CRM_USER_EMAIL?.trim().toLowerCase();
    const configuredPassword = process.env.CRM_USER_PASSWORD ?? '';
    if (!secret || secret.length < 32 || !configuredPassword || !configuredEmail || !safe(body.data.email.toLowerCase(), configuredEmail) || !safe(body.data.password, configuredPassword)) return res.status(401).json({ error: 'E-posta veya parola hatalı. Yerel giriş bilgilerinizi .env dosyasında yapılandırın.' });
    const tenant = await tenantPromise;
    const email = configuredEmail;
    const user = await prisma.user.findUnique({ where: { tenantId_email: { tenantId: tenant.id, email } } });
    if (!user) return res.status(401).json({ error: 'Bu çalışma alanı için kullanıcı yapılandırılmamış.' });
    const value: Session = { tenantId: tenant.id, email, role: user.role, exp: Date.now() + 1000 * 60 * 60 * 24 * 7 };
    res.setHeader('Set-Cookie', `${cookieName}=${serializeSession(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
    return res.json({ email, role: value.role, tenantName: tenant.name });
  } catch (err) { next(err); }
});
app.post('/api/auth/logout', (_req, res) => { res.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`); res.status(204).end(); });
app.get('/api/auth/me', asyncRoute(async (req, res) => { const t = await prisma.tenant.findUnique({ where: { id: req.session.tenantId } }); res.json({ email: req.session.email, role: req.session.role, tenantName: t?.name ?? 'CRM' }); }));

const taskBody = z.object({ title: requiredString(180), description: optionalString(2000), dueAt: dateValue.optional().nullable() });
app.get('/api/tasks', requireStaff, asyncRoute(async (req, res) => res.json(await prisma.task.findMany({ where: { tenantId: req.session.tenantId }, orderBy: [{ status: 'asc' }, { dueAt: 'asc' }, { createdAt: 'desc' }], take: 500 }))));
app.post('/api/tasks', requireStaff, asyncRoute(async (req, res) => { const p = taskBody.safeParse(req.body); if (!p.success) return errorFor(res, p.error.issues); const task = await prisma.task.create({ data: { ...p.data, tenantId: req.session.tenantId, ownerEmail: req.session.email, dueAt: p.data.dueAt ? new Date(p.data.dueAt) : null } }); res.status(201).json(task); }));
app.patch('/api/tasks/:id', requireStaff, asyncRoute(async (req, res) => { const p = z.object({ title: requiredString(180).optional(), description: z.string().trim().max(2000).nullable().optional(), dueAt: dateValue.nullable().optional(), status: z.enum(['OPEN', 'DONE', 'CANCELLED']).optional() }).safeParse(req.body); if (!p.success) return errorFor(res, p.error.issues); const current = await prisma.task.findFirst({ where: { id: paramId(req), tenantId: req.session.tenantId } }); if (!current) return res.status(404).json({ error: 'Görev bulunamadı.' }); const task = await prisma.task.update({ where: { id: current.id }, data: { ...p.data, dueAt: p.data.dueAt ? new Date(p.data.dueAt) : p.data.dueAt } }); res.json(task); }));

app.get('/api/dashboard', requireSales, asyncRoute(async (req, res) => {
  const tenantId = req.session.tenantId;
  const now = new Date(); const in24 = new Date(now.getTime() + 24 * 60 * 60 * 1000); const in7 = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const [counts, actions, latest] = await Promise.all([
    Promise.all(statusValues.map(async status => ({ status, count: await prisma.customer.count({ where: { tenantId, salesStatus: status } }) }))),
    prisma.callAction.findMany({ where: { tenantId, status: 'OPEN', scheduledAt: { lte: in7 } }, include: { customer: { include: { offers: { orderBy: { offerDate: 'desc' }, take: 1 } } } }, orderBy: { scheduledAt: 'asc' }, take: 150 }),
    prisma.customer.findMany({ where: { tenantId }, include: { actions: { where: { status: 'OPEN' }, orderBy: { scheduledAt: 'asc' }, take: 1 }, conversations: { orderBy: { occurredAt: 'desc' }, take: 1 }, offers: { orderBy: { offerDate: 'desc' }, take: 1 } }, orderBy: { updatedAt: 'desc' }, take: 8 }),
  ]);
  res.json({ counts: Object.fromEntries(counts.map(c => [c.status, c.count])), actions: actions.map(a => ({ ...a, overdue: a.scheduledAt < now, dueSoon: a.scheduledAt <= in24, withinSevenDays: a.scheduledAt <= in7 })), customers: latest });
}));

app.get('/api/customers', requireSales, asyncRoute(async (req, res) => {
  const tenantId = req.session.tenantId; const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
  const where: Prisma.CustomerWhereInput = { tenantId, ...(statusValues.includes(req.query.status as typeof statusValues[number]) ? { salesStatus: req.query.status as typeof statusValues[number] } : {}), ...(products.includes(req.query.product as string) ? { productGroup: req.query.product as string } : {}), ...(typeof req.query.city === 'string' && req.query.city ? { city: { contains: req.query.city.slice(0, 100) } } : {}), ...(typeof req.query.from === 'string' && !Number.isNaN(Date.parse(req.query.from)) ? { createdAt: { gte: new Date(req.query.from) } } : {}), ...(q ? { OR: [{ name: { contains: q } }, { phone: { contains: q } }, { alternatePhone: { contains: q } }, { code: { contains: q } }, { needSummary: { contains: q } }, { offers: { some: { number: { contains: q } } } }] } : {}) };
  const customers = await prisma.customer.findMany({ where, include: { actions: { where: { status: 'OPEN' }, orderBy: { scheduledAt: 'asc' }, take: 1 }, conversations: { orderBy: { occurredAt: 'desc' }, take: 1 }, offers: { orderBy: { offerDate: 'desc' }, take: 1 } }, orderBy: { updatedAt: 'desc' }, take: 500 });
  res.json(customers);
}));
app.post('/api/customers', requireSales, asyncRoute(async (req, res) => {
  const parsed = customerBody.safeParse(req.body); if (!parsed.success) return errorFor(res, parsed.error.issues);
  const data = parsed.data; const tenantId = req.session.tenantId;
  const customer = await prisma.$transaction(async tx => {
    const { firstCallAt, firstCallNote, firstNote, ...customerFields } = data;
    const code = `M-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const created = await tx.customer.create({ data: { ...customerFields, tenantId, code, actions: firstCallAt ? { create: { tenantId, scheduledAt: new Date(firstCallAt), note: firstCallNote } } : undefined, conversations: firstNote ? { create: { tenantId, channel: 'INBOUND_CALL', outcome: 'İlk görüşme', note: firstNote } } : undefined, audits: { create: { tenantId, actorEmail: req.session.email, event: 'Müşteri kaydı oluşturuldu' } } }, include: { actions: true, conversations: true } });
    return created;
  });
  res.status(201).json(customer);
}));
app.get('/api/customers/:id', requireSales, asyncRoute(async (req, res) => {
  const item = await prisma.customer.findFirst({ where: { id: paramId(req), tenantId: req.session.tenantId }, include: { actions: { orderBy: { scheduledAt: 'desc' } }, conversations: { orderBy: { occurredAt: 'desc' } }, offers: { include: { items: true, attachments: { select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } } }, orderBy: { offerDate: 'desc' } }, audits: { orderBy: { createdAt: 'desc' } } } });
  if (!item) return res.status(404).json({ error: 'Müşteri kaydı bulunamadı.' }); res.json(item);
}));
app.patch('/api/customers/:id/status', requireSales, asyncRoute(async (req, res) => {
  const parsed = z.object({ status: z.enum(statusValues), reason: optionalString(500), closeOtherActions: z.boolean().default(false) }).safeParse(req.body);
  if (!parsed.success) return errorFor(res, parsed.error.issues);
  const { status, reason, closeOtherActions } = parsed.data;
  if (status === 'OLUMSUZ' && !reason) return res.status(400).json({ error: 'Olumsuz duruma geçmek için bir neden belirtin.' });
  const tid = req.session.tenantId;
  const result = await prisma.$transaction(async tx => {
    const customer = await tx.customer.findFirst({ where: { id: paramId(req), tenantId: tid } });
    if (!customer) throw Object.assign(new Error('Müşteri kaydı bulunamadı.'), { status: 404 });
    if (status === 'ILERI_TARIHLI') { const next = await tx.callAction.findFirst({ where: { tenantId: tid, customerId: customer.id, status: 'OPEN', scheduledAt: { gt: new Date() } } }); if (!next) throw Object.assign(new Error('İleri Tarihli durumu için gelecekte açık bir arama aksiyonu planlayın.'), { status: 400 }); }
    if (status === 'OLUMSUZ') await tx.callAction.updateMany({ where: { tenantId: tid, customerId: customer.id, status: 'OPEN' }, data: { status: 'CANCELLED', resultNote: `İptal nedeni: ${reason}` } });
    if (status === 'OLUMLU' && closeOtherActions) await tx.callAction.updateMany({ where: { tenantId: tid, customerId: customer.id, status: 'OPEN' }, data: { status: 'CANCELLED', resultNote: 'Olumlu durum seçildi.' } });
    const updated = await tx.customer.update({ where: { id: customer.id }, data: { salesStatus: status, negativeReason: status === 'OLUMSUZ' ? reason : null } });
    await tx.auditLog.create({ data: { tenantId: tid, customerId: customer.id, actorEmail: req.session.email, event: 'Satış durumu değiştirildi', details: `${customer.salesStatus} → ${status}${reason ? ` · ${reason}` : ''}` } });
    return updated;
  }); res.json(result);
}));

const actionBase = z.object({ customerId: requiredString(40), scheduledAt: dateValue, note: optionalString(1000) });
app.get('/api/actions', requireSales, asyncRoute(async (req, res) => { const status = ['OPEN', 'COMPLETED', 'CANCELLED'].includes(req.query.status as string) ? req.query.status as 'OPEN' | 'COMPLETED' | 'CANCELLED' : undefined; res.json(await prisma.callAction.findMany({ where: { tenantId: req.session.tenantId, ...(status ? { status } : {}) }, include: { customer: true }, orderBy: [{ status: 'asc' }, { scheduledAt: 'asc' }], take: 500 })); }));
app.post('/api/actions', requireSales, asyncRoute(async (req, res) => { const p = actionBase.safeParse(req.body); if (!p.success) return errorFor(res, p.error.issues); const c = await prisma.customer.findFirst({ where: { id: p.data.customerId, tenantId: req.session.tenantId } }); if (!c) return res.status(404).json({ error: 'Müşteri kaydı bulunamadı.' }); const a = await prisma.$transaction(async tx => { const item = await tx.callAction.create({ data: { ...p.data, tenantId: req.session.tenantId, scheduledAt: new Date(p.data.scheduledAt) } }); if (c.salesStatus !== 'OLUMSUZ' && c.salesStatus !== 'OLUMLU') await tx.customer.update({ where: { id: c.id }, data: { salesStatus: 'ILERI_TARIHLI' } }); return item; }); res.status(201).json(a); }));
app.patch('/api/actions/:id', requireSales, asyncRoute(async (req, res) => { const p = z.object({ scheduledAt: dateValue.optional(), note: optionalString(1000), cancel: z.boolean().optional() }).safeParse(req.body); if (!p.success) return errorFor(res, p.error.issues); const current = await prisma.callAction.findFirst({ where: { id: paramId(req), tenantId: req.session.tenantId, status: 'OPEN' } }); if (!current) return res.status(404).json({ error: 'Açık arama aksiyonu bulunamadı.' }); const action = await prisma.callAction.update({ where: { id: current.id }, data: p.data.cancel ? { status: 'CANCELLED' } : { scheduledAt: p.data.scheduledAt ? new Date(p.data.scheduledAt) : undefined, note: p.data.note } }); res.json(action); }));
app.post('/api/actions/:id/complete', requireSales, asyncRoute(async (req, res) => {
  const p = z.object({ result: z.enum(['RETRY', 'POSITIVE', 'NEGATIVE']), resultNote: requiredString(1000), nextAt: dateValue.optional(), nextNote: optionalString(1000), closeOtherActions: z.boolean().default(false) }).safeParse(req.body); if (!p.success) return errorFor(res, p.error.issues);
  if (p.data.result === 'RETRY' && !p.data.nextAt) return res.status(400).json({ error: 'Yeniden arama için tarih ve saat seçin.' });
  if (p.data.result === 'NEGATIVE' && !p.data.resultNote.trim()) return res.status(400).json({ error: 'Olumsuz sonuç için neden belirtin.' });
  const result = await prisma.$transaction(async tx => {
    const action = await tx.callAction.findFirst({ where: { id: paramId(req), tenantId: req.session.tenantId, status: 'OPEN' }, include: { customer: true } }); if (!action) throw Object.assign(new Error('Açık arama aksiyonu bulunamadı.'), { status: 404 });
    await tx.callAction.update({ where: { id: action.id }, data: { status: 'COMPLETED', result: p.data.result, resultNote: p.data.resultNote, completedAt: new Date() } });
    await tx.conversation.create({ data: { tenantId: req.session.tenantId, customerId: action.customerId, channel: 'OUTBOUND_CALL', outcome: p.data.result === 'RETRY' ? 'Yeniden aranacak' : p.data.result === 'POSITIVE' ? 'Olumlu' : 'Olumsuz', note: p.data.resultNote } });
    if (p.data.result === 'RETRY') { await tx.callAction.create({ data: { tenantId: req.session.tenantId, customerId: action.customerId, scheduledAt: new Date(p.data.nextAt!), note: p.data.nextNote } }); await tx.customer.update({ where: { id: action.customerId }, data: { salesStatus: 'ILERI_TARIHLI' } }); }
    if (p.data.result === 'NEGATIVE') { await tx.callAction.updateMany({ where: { tenantId: req.session.tenantId, customerId: action.customerId, status: 'OPEN' }, data: { status: 'CANCELLED', resultNote: 'Olumsuz arama sonucu.' } }); await tx.customer.update({ where: { id: action.customerId }, data: { salesStatus: 'OLUMSUZ', negativeReason: p.data.resultNote } }); }
    if (p.data.result === 'POSITIVE') { if (p.data.closeOtherActions) await tx.callAction.updateMany({ where: { tenantId: req.session.tenantId, customerId: action.customerId, status: 'OPEN' }, data: { status: 'CANCELLED', resultNote: 'Olumlu arama sonucu.' } }); await tx.customer.update({ where: { id: action.customerId }, data: { salesStatus: 'OLUMLU' } }); }
    return { ok: true };
  }); res.json(result);
}));
app.post('/api/conversations', requireSales, asyncRoute(async (req, res) => { const p = z.object({ customerId: requiredString(40), channel: z.enum(channelValues), occurredAt: dateValue, outcome: requiredString(500), note: optionalString(3000), status: z.enum(statusValues).optional(), reason: optionalString(500), nextAt: dateValue.optional(), nextNote: optionalString(1000), createOffer: z.boolean().default(false) }).safeParse(req.body); if (!p.success) return errorFor(res, p.error.issues); const d = p.data; if (d.status === 'OLUMSUZ' && !d.reason) return res.status(400).json({ error: 'Olumsuz durum için neden belirtin.' }); if (d.status === 'ILERI_TARIHLI' && !d.nextAt) return res.status(400).json({ error: 'İleri Tarihli durumu için arama zamanı seçin.' }); const customer = await prisma.customer.findFirst({ where: { id: d.customerId, tenantId: req.session.tenantId } }); if (!customer) return res.status(404).json({ error: 'Müşteri kaydı bulunamadı.' }); await prisma.$transaction(async tx => { await tx.conversation.create({ data: { tenantId: req.session.tenantId, customerId: d.customerId, channel: d.channel, occurredAt: new Date(d.occurredAt), outcome: d.outcome, note: d.note } }); if (d.nextAt) await tx.callAction.create({ data: { tenantId: req.session.tenantId, customerId: d.customerId, scheduledAt: new Date(d.nextAt), note: d.nextNote } }); if (d.status) { await tx.customer.update({ where: { id: d.customerId }, data: { salesStatus: d.status, negativeReason: d.status === 'OLUMSUZ' ? d.reason : null } }); await tx.auditLog.create({ data: { tenantId: req.session.tenantId, customerId: d.customerId, actorEmail: req.session.email, event: 'Görüşmede satış durumu güncellendi', details: `${customer.salesStatus} → ${d.status}` } }); } }); res.status(201).json({ ok: true, createOffer: d.createOffer }); }));

const offerBody = z.object({ customerId: requiredString(40), number: z.string().trim().max(80).optional().default(''), offerDate: dateValue, validUntil: dateValue, subject: requiredString(300), notes: optionalString(3000), currency: z.enum(['TRY', 'USD', 'EUR']), vatIncluded: z.boolean(), shippingIncluded: z.boolean(), installationBy: z.enum(['CUSTOMER', 'COMPANY']), foundationExcluded: z.boolean(), items: z.array(z.object({ name: requiredString(180), description: optionalString(500), quantity: z.number().positive().max(1_000_000), unit: requiredString(30), unitPrice: z.number().nonnegative().max(1_000_000_000) })).min(1).max(80), createFollowUp: z.boolean().default(true), followUpAt: dateValue.optional(), followUpNote: optionalString(1000) }).superRefine((x, ctx) => { if (new Date(x.validUntil) < new Date(x.offerDate)) ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'Geçerlilik tarihi teklif tarihinden önce olamaz.' }); if (x.createFollowUp && !x.followUpAt) ctx.addIssue({ code: 'custom', path: ['followUpAt'], message: 'Teklif takibi için tarih ve saat seçin.' }); });
app.get('/api/offers', requireSales, asyncRoute(async (req, res) => res.json(await prisma.offer.findMany({ where: { tenantId: req.session.tenantId }, include: { customer: true, items: true, attachments: { select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } } }, orderBy: { offerDate: 'desc' }, take: 500 }))));
app.post('/api/offers', requireSales, asyncRoute(async (req, res) => { const p = offerBody.safeParse(req.body); if (!p.success) return errorFor(res, p.error.issues); const d = p.data; const customer = await prisma.customer.findFirst({ where: { id: d.customerId, tenantId: req.session.tenantId } }); if (!customer) return res.status(404).json({ error: 'Müşteri kaydı bulunamadı.' }); const offer = await prisma.$transaction(async tx => { const number = d.number || `T-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`; const created = await tx.offer.create({ data: { tenantId: req.session.tenantId, customerId: d.customerId, number, offerDate: new Date(d.offerDate), validUntil: new Date(d.validUntil), subject: d.subject, notes: d.notes, currency: d.currency, vatIncluded: d.vatIncluded, shippingIncluded: d.shippingIncluded, installationBy: d.installationBy, foundationExcluded: d.foundationExcluded, items: { create: d.items.map(i => ({ ...i, total: Math.round(i.quantity * i.unitPrice * 100) / 100 })) } }, include: { items: true, customer: true } }); if (d.createFollowUp && d.followUpAt) { await tx.callAction.create({ data: { tenantId: req.session.tenantId, customerId: customer.id, scheduledAt: new Date(d.followUpAt), note: d.followUpNote || `Teklif ${number} takibi` } }); if (!['OLUMSUZ', 'OLUMLU'].includes(customer.salesStatus)) await tx.customer.update({ where: { id: customer.id }, data: { salesStatus: 'ILERI_TARIHLI' } }); } await tx.auditLog.create({ data: { tenantId: req.session.tenantId, customerId: customer.id, actorEmail: req.session.email, event: 'Teklif oluşturuldu', details: number } }); return created; }); res.status(201).json(offer); }));
const storageDirectory = () => path.resolve(process.cwd(), process.env.UPLOAD_DIR?.trim() || './storage');
const detectImageOrPdf = (buffer: Buffer) => {
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') return { mimeType: 'application/pdf', extension: 'pdf' };
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mimeType: 'image/png', extension: 'png' };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mimeType: 'image/jpeg', extension: 'jpg' };
  return null;
};
app.post('/api/offers/:id/attachments', requireAuth, upload.array('files', 5), asyncRoute(async (req, res) => {
  const offer = await prisma.offer.findFirst({ where: { id: paramId(req), tenantId: req.session.tenantId }, select: { id: true } });
  if (!offer) return res.status(404).json({ error: 'Teklif kaydı bulunamadı.' });
  const files = (req.files ?? []) as Express.Multer.File[];
  if (!files.length) return res.status(400).json({ error: 'Yüklenecek PDF veya görsel seçin.' });
  const prepared = files.map(file => ({ file, detected: detectImageOrPdf(file.buffer) }));
  if (prepared.some(f => !f.detected)) return res.status(400).json({ error: 'Yalnızca PDF, PNG ve JPEG dosyaları yüklenebilir.' });
  const written: string[] = [];
  try {
    await mkdir(storageDirectory(), { recursive: true });
    const data = prepared.map(({ file, detected }) => {
      const storageKey = `${randomUUID()}.${detected!.extension}`;
      const fileName = Array.from(path.basename(file.originalname)).filter(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127).join('').slice(0, 180) || `ek.${detected!.extension}`;
      return { storageKey, fileName, mimeType: detected!.mimeType, size: file.size, buffer: file.buffer };
    });
    for (const item of data) { const filePath = path.join(storageDirectory(), item.storageKey); await writeFile(filePath, item.buffer, { flag: 'wx' }); written.push(filePath); }
    const attachments = await prisma.$transaction(data.map(item => prisma.offerAttachment.create({ data: { offerId: offer.id, fileName: item.fileName, storageKey: item.storageKey, mimeType: item.mimeType, size: item.size }, select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } })));
    res.status(201).json(attachments);
  } catch (error) {
    await Promise.all(written.map(filePath => unlink(filePath).catch(() => undefined)));
    throw error;
  }
}));
app.get('/api/offers/:offerId/attachments/:id/download', requireSales, asyncRoute(async (req, res) => {
  const attachment = await prisma.offerAttachment.findFirst({ where: { id: paramId(req), offer: { id: Array.isArray(req.params.offerId) ? req.params.offerId[0] : req.params.offerId, tenantId: req.session.tenantId } } });
  if (!attachment) return res.status(404).json({ error: 'Dosya eki bulunamadı.' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.download(path.join(storageDirectory(), attachment.storageKey), attachment.fileName, error => { if (error && !res.headersSent) res.status(404).json({ error: 'Dosya bu cihazda bulunamadı.' }); });
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'İstenen işlem bulunamadı.' }));
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => { void _next; console.error('[api]', err instanceof Error ? err.message : 'Beklenmeyen sunucu hatası'); const unique = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'; const uploadError = err instanceof multer.MulterError; const status = unique ? 409 : uploadError ? err.code === 'LIMIT_FILE_SIZE' ? 413 : 400 : typeof err === 'object' && err && 'status' in err ? Number((err as { status: unknown }).status) : err instanceof SyntaxError ? 400 : 500; res.status(status >= 400 && status < 600 ? status : 500).json({ error: unique ? 'Bu müşteri veya teklif numarası zaten kullanılıyor. Farklı bir numara deneyin.' : uploadError ? status === 413 ? 'Dosya başına 10 MB, yükleme başına en fazla 5 dosya seçin.' : 'Dosya yükleme sınırlarını kontrol edin.' : status >= 500 ? 'İşlem kaydedilemedi. Bilgileri kontrol edip yeniden deneyin.' : status === 400 ? 'İstek biçimi geçersiz. Alanları kontrol edip yeniden deneyin.' : (err as Error)?.message ?? 'İşlem tamamlanamadı.' }); });
const here = path.dirname(fileURLToPath(import.meta.url));
app.use(express.static(path.resolve(here, '../dist')));
app.get(/.*/, (_req, res) => res.sendFile(path.resolve(here, '../dist/index.html')));
const port = Number(process.env.PORT) || 3000;
if (!secret || secret.length < 32) console.warn('SESSION_SECRET en az 32 karakter olmalı; giriş devre dışı. .env.example dosyasını tamamlayın.');
app.listen(port, '127.0.0.1', () => console.info(`Rota CRM http://127.0.0.1:${port}`));
