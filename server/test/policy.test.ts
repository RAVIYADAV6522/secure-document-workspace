/** Unit tests of the pure policy. Each layer is tested on its own (see decision notes: mutation testing). */
import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { can, effectiveLevel, grantedLevel, shareRuleViolation, type Actor, type PolicyDoc } from '../src/policy.js';

const id = () => new Types.ObjectId();
const owner: Actor = { _id: id(), role: 'editor' };
const editor: Actor = { _id: id(), role: 'editor' };
const viewer: Actor = { _id: id(), role: 'viewer' };
const admin: Actor = { _id: id(), role: 'admin' };
const group = id();
const doc = (grants: PolicyDoc['grants'] = [], deletedAt: Date | null = null): PolicyDoc => ({ ownerId: owner._id, grants, deletedAt });

describe('grantedLevel', () => {
  it('caps an edit grant at view for the viewer role', () => {
    expect(grantedLevel(viewer, [], doc([{ subjectType: 'user', subjectId: viewer._id, level: 'edit' }]))).toBe('view');
    expect(grantedLevel(viewer, [String(group)], doc([{ subjectType: 'group', subjectId: group, level: 'edit' }]))).toBe('view');
  });
  it('takes the most generous of direct and group grants', () => {
    const d = doc([
      { subjectType: 'user', subjectId: editor._id, level: 'view' },
      { subjectType: 'group', subjectId: group, level: 'edit' },
    ]);
    expect(grantedLevel(editor, [String(group)], d)).toBe('edit');
    expect(grantedLevel(editor, [], d)).toBe('view');
  });
  it('a group grant does not apply to non-members, and a user grant only to that user', () => {
    expect(grantedLevel(editor, [], doc([{ subjectType: 'group', subjectId: group, level: 'edit' }]))).toBe('none');
    expect(grantedLevel(editor, [], doc([{ subjectType: 'user', subjectId: viewer._id, level: 'view' }]))).toBe('none');
  });
});

describe('can', () => {
  it('owner demoted to viewer keeps view but loses every write action', () => {
    const demoted: Actor = { _id: owner._id, role: 'viewer' };
    expect(effectiveLevel(demoted, [], doc())).toBe('owner');
    expect(can(demoted, [], doc(), 'view')).toBe(true);
    for (const a of ['uploadVersion', 'share', 'manageLinks', 'delete'] as const) expect(can(demoted, [], doc(), a)).toBe(false);
    expect(can(demoted, [], doc([], new Date()), 'restore')).toBe(false);
  });
  it('edit grantee may upload versions but not share, link or delete', () => {
    const d = doc([{ subjectType: 'user', subjectId: editor._id, level: 'edit' }]);
    expect(can(editor, [], d, 'uploadVersion')).toBe(true);
    for (const a of ['share', 'manageLinks', 'delete'] as const) expect(can(editor, [], d, a)).toBe(false);
  });
  it('trashed: only owner/admin can view/restore/purge; grantees only see the tombstone', () => {
    const d = doc([{ subjectType: 'user', subjectId: editor._id, level: 'edit' }], new Date());
    expect(can(editor, [], d, 'seeTombstone')).toBe(true);
    expect(can(editor, [], d, 'view')).toBe(false);
    expect(can(editor, [], d, 'restore')).toBe(false);
    expect(can(owner, [], d, 'view')).toBe(true);
    expect(can(admin, [], d, 'purge')).toBe(true);
    expect(can(owner, [], d, 'uploadVersion')).toBe(false);
  });
  it('no relationship means no action at all', () => {
    for (const a of ['seeTombstone', 'view', 'uploadVersion', 'share', 'delete'] as const) expect(can(editor, [], doc(), a)).toBe(false);
  });
});

describe('shareRuleViolation', () => {
  it('editors give view only; nobody gives a viewer edit', () => {
    expect(shareRuleViolation(editor, 'edit', 'editor')).toMatch(/only give view/);
    expect(shareRuleViolation(editor, 'view', 'viewer')).toBeNull();
    expect(shareRuleViolation(admin, 'edit', 'viewer')).toMatch(/never/);
    expect(shareRuleViolation(admin, 'edit', 'editor')).toBeNull();
    expect(shareRuleViolation(admin, 'edit', undefined)).toBeNull(); // group: capped per member
  });
});
