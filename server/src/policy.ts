/**
 * THE authorization policy. Pure functions, no I/O.
 * Every route decides access through these functions (via getAuthorizedDocument / visibilityFilter).
 */
import { Types } from 'mongoose';
import type { GrantLevel, IGrant, Role } from './models.js';

export interface Actor {
  _id: Types.ObjectId;
  role: Role;
}

export interface PolicyDoc {
  ownerId: Types.ObjectId;
  grants: IGrant[];
  deletedAt: Date | null;
}

export type Level = 'none' | 'view' | 'edit' | 'owner' | 'admin';

export type Action =
  | 'seeTombstone' // see that a trashed doc existed: name, who deleted it, when
  | 'view' // metadata, content, versions, download
  | 'uploadVersion'
  | 'share' // grant and revoke access
  | 'manageLinks' // temporary links
  | 'delete' // soft delete
  | 'restore'
  | 'purge'; // permanent delete

const RANK: Record<'none' | GrantLevel, number> = { none: 0, view: 1, edit: 2 };

/** The most generous grant from direct and group grants, capped by the person's role. */
export function grantedLevel(actor: Actor, groupIds: string[], doc: PolicyDoc): 'none' | GrantLevel {
  const me = String(actor._id);
  let best: 'none' | GrantLevel = 'none';
  for (const g of doc.grants) {
    const sid = String(g.subjectId);
    const applies = g.subjectType === 'user' ? sid === me : groupIds.includes(sid);
    if (applies && RANK[g.level] > RANK[best]) best = g.level;
  }
  // Role cap: a document permission never exceeds what the role allows.
  if (actor.role === 'viewer' && best === 'edit') best = 'view';
  return best;
}

export function effectiveLevel(actor: Actor, groupIds: string[], doc: PolicyDoc): Level {
  if (actor.role === 'admin') return 'admin';
  if (String(doc.ownerId) === String(actor._id)) return 'owner';
  return grantedLevel(actor, groupIds, doc);
}

export function can(actor: Actor, groupIds: string[], doc: PolicyDoc, action: Action): boolean {
  const level = effectiveLevel(actor, groupIds, doc);
  if (level === 'none') return false;
  const trashed = doc.deletedAt != null;
  const roleCanWrite = actor.role !== 'viewer';
  // A "manager" is an admin, or the owner while their role still allows writing.
  const isManager = level === 'admin' || (level === 'owner' && roleCanWrite);

  switch (action) {
    case 'seeTombstone':
      return true;
    case 'view':
      return trashed ? level === 'admin' || level === 'owner' : true;
    case 'uploadVersion':
      return !trashed && roleCanWrite && (level === 'admin' || level === 'owner' || level === 'edit');
    case 'share':
    case 'manageLinks':
    case 'delete':
      return !trashed && isManager;
    case 'restore':
    case 'purge':
      return trashed && isManager;
  }
}

export function canCreateDocument(actor: Actor): boolean {
  return actor.role === 'admin' || actor.role === 'editor';
}

/**
 * Can `actor` give `level` to a subject? `targetRole` is set for user subjects (undefined for groups).
 * Returns an error message, or null when allowed.
 */
export function shareRuleViolation(actor: Actor, level: GrantLevel, targetRole?: Role): string | null {
  if (level === 'edit' && actor.role !== 'admin') return 'Editors can only give view access.';
  if (level === 'edit' && targetRole === 'viewer') return 'Viewers can never be given edit access.';
  return null;
}

/** MongoDB filter for documents the actor may see (owned, or granted directly or via a group). */
export function visibilityFilter(actor: Actor, groupIds: string[]): Record<string, unknown> {
  if (actor.role === 'admin') return {};
  const subjects = [actor._id, ...groupIds.map((g) => new Types.ObjectId(g))];
  return { $or: [{ ownerId: actor._id }, { 'grants.subjectId': { $in: subjects } }] };
}

export function permissionsFor(actor: Actor, groupIds: string[], doc: PolicyDoc) {
  return {
    level: effectiveLevel(actor, groupIds, doc),
    canView: can(actor, groupIds, doc, 'view'),
    canUploadVersion: can(actor, groupIds, doc, 'uploadVersion'),
    canShare: can(actor, groupIds, doc, 'share'),
    canManageLinks: can(actor, groupIds, doc, 'manageLinks'),
    canDelete: can(actor, groupIds, doc, 'delete'),
    canRestore: can(actor, groupIds, doc, 'restore'),
    canPurge: can(actor, groupIds, doc, 'purge'),
  };
}
