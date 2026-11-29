import type { Request } from 'express';
import { Types } from 'mongoose';
import { config } from './config.js';
import { HttpError, NOT_FOUND } from './errors.js';
import { DocumentModel, ShareLink, User, Version, type IDocument } from './models.js';
import { can, effectiveLevel, permissionsFor, type Action } from './policy.js';
import { removeFile, saveBuffer } from './storage.js';

const ACTION_TEXT: Record<Action, string> = {
  seeTombstone: 'see this document',
  view: 'open this document',
  uploadVersion: 'upload a new version of this document',
  share: 'change sharing on this document',
  manageLinks: 'manage temporary links for this document',
  delete: 'delete this document',
  restore: 'restore this document',
  purge: 'permanently delete this document',
};

/**
 * THE single way a route turns a document id into a document.
 * - Not visible to the caller (or does not exist / malformed id)  -> 404 (indistinguishable)
 * - Visible but action not allowed                                -> 403 (or 409 for trash state)
 */
export async function getAuthorizedDocument(req: Request, id: string, action: Action) {
  const { user, groupIds } = req.auth!;
  if (!Types.ObjectId.isValid(id)) throw NOT_FOUND();
  const doc = await DocumentModel.findById(id);
  if (!doc || doc.currentVersion < 1) throw NOT_FOUND();
  const level = effectiveLevel(user, groupIds, doc);
  if (level === 'none') throw NOT_FOUND();
  if (!can(user, groupIds, doc, action)) {
    const trashed = doc.deletedAt != null;
    if ((action === 'restore' || action === 'purge') && !trashed) {
      throw new HttpError(409, 'This document is not in the trash.', 'not_trashed');
    }
    if (trashed && action !== 'restore' && action !== 'purge') {
      throw new HttpError(409, 'This document is in the trash.', 'trashed');
    }
    throw new HttpError(403, `You don't have permission to ${ACTION_TEXT[action]}.`, 'forbidden');
  }
  return doc;
}

async function namesFor(ids: (Types.ObjectId | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  const users = await User.find({ _id: { $in: unique } }).select('name').lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}

/** Full DTO for people who may open the document; a tombstone for grantees of a trashed one. */
export async function toDtos(req: Request, docs: IDocument[]) {
  const { user, groupIds } = req.auth!;
  const names = await namesFor(docs.flatMap((d) => [d.ownerId, d.deletedBy]));
  return docs.map((d) => {
    const perms = permissionsFor(user, groupIds, d);
    const base = {
      id: String(d._id),
      filename: d.filename,
      fileType: d.fileType,
      deleted: d.deletedAt != null,
      deletedAt: d.deletedAt,
      deletedByName: d.deletedBy ? (names.get(String(d.deletedBy)) ?? 'Unknown user') : null,
    };
    if (!perms.canView) return { ...base, tombstone: true as const, permissions: perms };
    return {
      ...base,
      tombstone: false as const,
      ownerId: String(d.ownerId),
      ownerName: names.get(String(d.ownerId)) ?? 'Unknown user',
      size: d.size,
      currentVersion: d.currentVersion,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      purgeAt: d.deletedAt ? new Date(d.deletedAt.getTime() + config.trashRetentionMs) : null,
      permissions: perms,
    };
  });
}

/**
 * Adds a version safely under concurrency:
 *  1. write the bytes to a new random key (never overwrites anything)
 *  2. atomically $inc versionCounter, which gives this upload a unique number
 *  3. insert the version row (unique index on documentId+number is a backstop)
 *  4. move currentVersion forward with a conditional update (whoever has the highest number wins)
 * If 2 or 3 fails, the new file is deleted, so nothing is left unreferenced.
 */
export async function addVersion(
  documentId: Types.ObjectId,
  file: { buffer: Buffer; mimeType: string },
  uploadedBy: Types.ObjectId,
) {
  const storageKey = await saveBuffer(file.buffer);
  let number: number;
  try {
    const updated = await DocumentModel.findOneAndUpdate(
      { _id: documentId, deletedAt: null },
      { $inc: { versionCounter: 1 } },
      { returnDocument: 'after' },
    );
    if (!updated) throw new HttpError(409, 'The document was deleted while you were uploading.', 'trashed');
    number = updated.versionCounter;
    await Version.create({
      documentId,
      number,
      storageKey,
      size: file.buffer.length,
      mimeType: file.mimeType,
      uploadedBy,
    });
  } catch (err) {
    await removeFile(storageKey);
    throw err;
  }
  await DocumentModel.updateOne(
    { _id: documentId, currentVersion: { $lt: number } },
    { $set: { currentVersion: number, size: file.buffer.length } },
  );
  return number;
}

/** Permanent delete: DB rows first, then files (a crash leaves only unreferenced files, never dangling rows). */
export async function purgeDocument(documentId: Types.ObjectId) {
  const versions = await Version.find({ documentId }).select('storageKey').lean();
  await ShareLink.deleteMany({ documentId });
  await Version.deleteMany({ documentId });
  await DocumentModel.deleteOne({ _id: documentId });
  await Promise.all(versions.map((v) => removeFile(v.storageKey).catch(() => undefined)));
}

/** Removes documents that have been in the trash longer than the retention period. Idempotent. */
export async function purgeExpiredTrash(now = new Date()) {
  const cutoff = new Date(now.getTime() - config.trashRetentionMs);
  const expired = await DocumentModel.find({ deletedAt: { $ne: null, $lte: cutoff } }).select('_id').lean();
  for (const d of expired) await purgeDocument(d._id);
  return expired.length;
}
