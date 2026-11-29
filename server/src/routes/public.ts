import { Router, type Request } from 'express';
import { HttpError } from '../errors.js';
import { DocumentModel, ShareLink, Version } from '../models.js';
import { hashToken, sendVersion } from './documents.js';

/**
 * Anonymous access through a temporary link. The token gives exactly one thing: viewing the current
 * version of one document. Every request re-checks revoke, expiry and trash state.
 */
export const publicRouter = Router();

const EXPIRED = () => new HttpError(410, 'This link has expired.', 'expired');

async function resolveLink(req: Request) {
  const token = String(req.params.token ?? '');
  if (token.length < 20 || token.length > 100) throw new HttpError(404, 'Link not found', 'not_found');
  const link = await ShareLink.findOne({ tokenHash: hashToken(token) }).lean();
  if (!link) throw new HttpError(404, 'Link not found', 'not_found');
  if (link.revokedAt || link.expiresAt.getTime() <= Date.now()) throw EXPIRED();
  const doc = await DocumentModel.findById(link.documentId).lean();
  if (!doc) throw EXPIRED();
  if (doc.deletedAt) throw new HttpError(410, 'This document is no longer available.', 'unavailable');
  return { link, doc };
}

publicRouter.get('/links/:token', async (req, res) => {
  const { link, doc } = await resolveLink(req);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ filename: doc.filename, fileType: doc.fileType, size: doc.size, expiresAt: link.expiresAt, serverNow: new Date() });
});

publicRouter.get('/links/:token/content', async (req, res) => {
  const { doc } = await resolveLink(req);
  const v = await Version.findOne({ documentId: doc._id, number: doc.currentVersion }).lean();
  if (!v) throw EXPIRED();
  await sendVersion(res, doc.filename, v, true);
});
