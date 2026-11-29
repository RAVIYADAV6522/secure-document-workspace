import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { z } from 'zod';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { DocumentModel, Group, ShareLink, User, Version, FILE_TYPES, type IVersion } from '../models.js';
import { canCreateDocument, shareRuleViolation, visibilityFilter } from '../policy.js';
import { addVersion, getAuthorizedDocument, purgeDocument, toDtos } from '../documentService.js';
import { loadAuth } from '../auth.js';
import { cleanFilename, fileExists, openStream, validateUpload } from '../storage.js';

export const documentsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxFileBytes, files: 1 },
});

function requireFile(file: Express.Multer.File | undefined) {
  if (!file) throw new HttpError(400, 'Choose a file to upload (form field "file").', 'no_file');
  return file;
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const listQuery = z.object({
  q: z.string().max(200).optional(),
  type: z.enum(FILE_TYPES).optional(),
});

function searchFilters(q?: string, type?: string) {
  const f: Record<string, unknown>[] = [{ currentVersion: { $gte: 1 } }];
  if (q && q.trim()) f.push({ filename: { $regex: escapeRegex(q.trim()), $options: 'i' } });
  if (type) f.push({ fileType: type });
  return f;
}

// GET /api/documents: active documents the caller may see, plus tombstones of trashed documents
// that were shared with them (they are not the owner).
documentsRouter.get('/', async (req, res) => {
  const { q, type } = listQuery.parse(req.query);
  const { user, groupIds } = req.auth!;
  const trashState =
    user.role === 'admin'
      ? { deletedAt: null }
      : { $or: [{ deletedAt: null }, { deletedAt: { $ne: null }, ownerId: { $ne: user._id } }] };
  const filter = { $and: [visibilityFilter(user, groupIds), trashState, ...searchFilters(q, type)] };
  const docs = await DocumentModel.find(filter).sort({ updatedAt: -1 }).limit(500).lean();
  const items = await toDtos(req, docs);
  res.json({ items, total: items.length });
});

// GET /api/documents/trash: trashed documents the caller can manage (owner or admin).
documentsRouter.get('/trash', async (req, res) => {
  const { q, type } = listQuery.parse(req.query);
  const { user } = req.auth!;
  const own = user.role === 'admin' ? {} : { ownerId: user._id };
  const docs = await DocumentModel.find({ $and: [own, { deletedAt: { $ne: null } }, ...searchFilters(q, type)] })
    .sort({ deletedAt: -1 })
    .lean();
  const items = await toDtos(req, docs);
  res.json({ items, total: items.length });
});

documentsRouter.post('/', upload.single('file'), async (req, res) => {
  const { user } = req.auth!;
  if (!canCreateDocument(user)) throw new HttpError(403, 'Viewers cannot upload documents.', 'forbidden');
  const file = requireFile(req.file);
  const { fileType, mimeType } = validateUpload(file.originalname, file.buffer);
  const doc = await DocumentModel.create({
    filename: cleanFilename(file.originalname),
    fileType,
    ownerId: user._id,
    size: file.buffer.length,
  });
  try {
    await addVersion(doc._id, { buffer: file.buffer, mimeType }, user._id);
  } catch (err) {
    await DocumentModel.deleteOne({ _id: doc._id });
    throw err;
  }
  const fresh = await DocumentModel.findById(doc._id).lean();
  res.status(201).json((await toDtos(req, [fresh!]))[0]);
});

documentsRouter.get('/:id', async (req, res) => {
  let doc;
  try {
    doc = await getAuthorizedDocument(req, req.params.id, 'view');
  } catch (err) {
    // Grantees of a trashed document may still see its tombstone.
    if (err instanceof HttpError && err.code === 'trashed') {
      doc = await getAuthorizedDocument(req, req.params.id, 'seeTombstone');
    } else throw err;
  }
  res.json((await toDtos(req, [doc.toObject()]))[0]);
});

documentsRouter.get('/:id/versions', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'view');
  const versions = await Version.find({ documentId: doc._id }).sort({ number: -1 }).lean();
  const users = await User.find({ _id: { $in: versions.map((v) => v.uploadedBy) } }).select('name').lean();
  const names = new Map(users.map((u) => [String(u._id), u.name]));
  res.json({
    items: versions.map((v) => ({
      number: v.number,
      size: v.size,
      createdAt: v.createdAt,
      uploadedBy: String(v.uploadedBy),
      uploadedByName: names.get(String(v.uploadedBy)) ?? 'Unknown user',
      current: v.number === doc.currentVersion,
    })),
  });
});

export async function sendVersion(res: Response, filename: string, v: IVersion, inline: boolean) {
  if (!(await fileExists(v.storageKey))) throw new HttpError(500, 'The stored file is missing.');
  const type = v.mimeType.startsWith('text/') ? `${v.mimeType}; charset=utf-8` : v.mimeType;
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', String(v.size));
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  res.setHeader('Cache-Control', 'private, no-store');
  openStream(v.storageKey).pipe(res);
}

async function downloadVersion(req: Request, res: Response, n?: number) {
  const doc = await getAuthorizedDocument(req, String(req.params.id), 'view');
  const number = n ?? doc.currentVersion;
  const v = await Version.findOne({ documentId: doc._id, number }).lean();
  if (!v) throw new HttpError(404, 'Version not found');
  await sendVersion(res, doc.filename, v, req.query.inline === '1');
}

documentsRouter.get('/:id/download', (req, res) => downloadVersion(req, res));
documentsRouter.get('/:id/versions/:n/download', (req, res) => {
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(404, 'Version not found');
  return downloadVersion(req, res, n);
});

documentsRouter.post('/:id/versions', async (req, res) => {
  // Authorize BEFORE accepting the upload body.
  const doc = await getAuthorizedDocument(req, req.params.id, 'uploadVersion');
  await new Promise<void>((resolve, reject) => upload.single('file')(req, res, (e) => (e ? reject(e) : resolve())));
  const file = requireFile(req.file);
  const { fileType, mimeType } = validateUpload(file.originalname, file.buffer);
  if (fileType !== doc.fileType) {
    throw new HttpError(415, `A new version must be the same type as the document (${doc.fileType.toUpperCase()}).`, 'bad_type');
  }
  // Re-check after the (possibly slow) upload: role, groups or sharing may have changed meanwhile.
  req.auth = await loadAuth(String(req.auth!.user._id));
  await getAuthorizedDocument(req, req.params.id, 'uploadVersion');
  const number = await addVersion(doc._id, { buffer: file.buffer, mimeType }, req.auth!.user._id);
  res.status(201).json({ number });
});

documentsRouter.delete('/:id', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'delete');
  await DocumentModel.updateOne(
    { _id: doc._id, deletedAt: null },
    { $set: { deletedAt: new Date(), deletedBy: req.auth!.user._id } },
    { timestamps: false },
  );
  res.json({ ok: true });
});

documentsRouter.post('/:id/restore', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'restore');
  await DocumentModel.updateOne(
    { _id: doc._id, deletedAt: { $ne: null } },
    { $set: { deletedAt: null, deletedBy: null } },
    { timestamps: false },
  );
  res.json({ ok: true });
});

documentsRouter.delete('/:id/permanent', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'purge');
  await purgeDocument(doc._id);
  res.json({ ok: true });
});

// ---- Sharing ----

documentsRouter.get('/:id/grants', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'share');
  const userIds = doc.grants.filter((g) => g.subjectType === 'user').map((g) => g.subjectId);
  const groupIds = doc.grants.filter((g) => g.subjectType === 'group').map((g) => g.subjectId);
  const [users, groups] = await Promise.all([
    User.find({ _id: { $in: userIds } }).select('name role').lean(),
    Group.find({ _id: { $in: groupIds } }).select('name').lean(),
  ]);
  const name = new Map<string, string>([
    ...users.map((u) => [String(u._id), `${u.name} (${u.role})`] as [string, string]),
    ...groups.map((g) => [String(g._id), g.name] as [string, string]),
  ]);
  res.json({
    items: doc.grants.map((g) => ({
      subjectType: g.subjectType,
      subjectId: String(g.subjectId),
      level: g.level,
      name: name.get(String(g.subjectId)) ?? '(removed)',
    })),
  });
});

const grantBody = z.object({
  subjectType: z.enum(['user', 'group']),
  subjectId: z.string().refine((s) => Types.ObjectId.isValid(s), 'invalid id'),
  level: z.enum(['view', 'edit']),
});

documentsRouter.put('/:id/grants', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'share');
  const body = grantBody.parse(req.body);
  const actor = req.auth!.user;
  let targetRole;
  if (body.subjectType === 'user') {
    const target = await User.findById(body.subjectId).select('role').lean();
    if (!target) throw new HttpError(400, 'That user does not exist.');
    if (String(target._id) === String(doc.ownerId)) throw new HttpError(400, 'The owner already has full access.');
    targetRole = target.role;
  } else {
    const group = await Group.exists({ _id: body.subjectId });
    if (!group) throw new HttpError(400, 'That group does not exist.');
  }
  const violation = shareRuleViolation(actor, body.level, targetRole);
  if (violation) throw new HttpError(403, violation, 'forbidden');
  const subjectId = new Types.ObjectId(body.subjectId);
  // Replace any existing grant for the subject, atomically.
  await DocumentModel.updateOne({ _id: doc._id }, { $pull: { grants: { subjectType: body.subjectType, subjectId } } });
  await DocumentModel.updateOne(
    { _id: doc._id },
    { $push: { grants: { subjectType: body.subjectType, subjectId, level: body.level } } },
  );
  res.json({ ok: true });
});

documentsRouter.delete('/:id/grants/:subjectType/:subjectId', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'share');
  const { subjectType, subjectId } = req.params;
  if (!['user', 'group'].includes(subjectType) || !Types.ObjectId.isValid(subjectId)) throw new HttpError(404, 'Grant not found');
  await DocumentModel.updateOne(
    { _id: doc._id },
    { $pull: { grants: { subjectType, subjectId: new Types.ObjectId(subjectId) } } },
  );
  res.json({ ok: true });
});

// ---- Temporary links ----

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

documentsRouter.get('/:id/links', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'manageLinks');
  const links = await ShareLink.find({ documentId: doc._id, revokedAt: null, expiresAt: { $gt: new Date() } })
    .sort({ expiresAt: 1 })
    .lean();
  res.json({ items: links.map((l) => ({ id: String(l._id), expiresAt: l.expiresAt, createdAt: l.createdAt })) });
});

const linkBody = z.object({ durationMinutes: z.number().int().min(1).max(config.maxLinkMinutes) });

documentsRouter.post('/:id/links', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'manageLinks');
  const { durationMinutes } = linkBody.parse(req.body);
  const token = randomBytes(32).toString('base64url');
  const link = await ShareLink.create({
    documentId: doc._id,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + durationMinutes * 60_000),
    createdBy: req.auth!.user._id,
  });
  // The raw token is returned once and never stored.
  res.status(201).json({ id: String(link._id), token, path: `/share/${token}`, expiresAt: link.expiresAt });
});

documentsRouter.delete('/:id/links/:linkId', async (req, res) => {
  const doc = await getAuthorizedDocument(req, req.params.id, 'manageLinks');
  if (!Types.ObjectId.isValid(req.params.linkId)) throw new HttpError(404, 'Link not found');
  const r = await ShareLink.updateOne(
    { _id: req.params.linkId, documentId: doc._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  if (r.matchedCount === 0) throw new HttpError(404, 'Link not found');
  res.json({ ok: true });
});
