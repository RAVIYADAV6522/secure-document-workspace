/**
 * Role × action authorization matrix. Bob owns a document. Every other person is tested in
 * each relationship to it (no access, view grant, edit grant, admin).
 */
import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { grant, loginAll, uploadDoc, useDatabase, userId, type Agent } from './helpers.js';

useDatabase();

type Act = (a: Agent, id: string) => Promise<{ status: number }>;

// Filled in by setup(): a live link on the document and a third user to grant to / revoke from.
const ctx = { linkId: new Types.ObjectId().toString(), aliceId: new Types.ObjectId().toString() };

const ACTIONS: Record<string, Act> = {
  viewMeta: (a, id) => a.get(`/api/documents/${id}`),
  download: (a, id) => a.get(`/api/documents/${id}/download`),
  listVersions: (a, id) => a.get(`/api/documents/${id}/versions`),
  downloadOldVersion: (a, id) => a.get(`/api/documents/${id}/versions/1/download`),
  uploadVersion: (a, id) => a.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('v2'), 'report.txt'),
  listGrants: (a, id) => a.get(`/api/documents/${id}/grants`),
  createLink: (a, id) => a.post(`/api/documents/${id}/links`).send({ durationMinutes: 15 }),
  listLinks: (a, id) => a.get(`/api/documents/${id}/links`),
  addGrant: (a, id) => a.put(`/api/documents/${id}/grants`).send({ subjectType: 'user', subjectId: ctx.aliceId, level: 'view' }),
  removeGrant: (a, id) => a.delete(`/api/documents/${id}/grants/user/${ctx.aliceId}`),
  revokeLink: (a, id) => a.delete(`/api/documents/${id}/links/${ctx.linkId}`),
  restoreActive: (a, id) => a.post(`/api/documents/${id}/restore`),
  purgeActive: (a, id) => a.delete(`/api/documents/${id}/permanent`),
  softDelete: (a, id) => a.delete(`/api/documents/${id}`),
};

const MANAGE = { addGrant: 'ok', removeGrant: 'ok', revokeLink: 'ok', restoreActive: 409, purgeActive: 409 } as const;
const GRANTEE = { addGrant: 403, removeGrant: 403, revokeLink: 403, restoreActive: 409, purgeActive: 409 } as const;
const HIDDEN = { addGrant: 404, removeGrant: 404, revokeLink: 404, restoreActive: 404, purgeActive: 404 } as const;

// Expected status per relationship. Grant changes are tested separately below.
const OK = 'ok';
const MATRIX: Record<string, Record<keyof typeof ACTIONS, number | typeof OK>> = {
  admin: { viewMeta: OK, download: OK, listVersions: OK, downloadOldVersion: OK, uploadVersion: OK, listGrants: OK, createLink: OK, listLinks: OK, softDelete: OK, ...MANAGE },
  owner: { viewMeta: OK, download: OK, listVersions: OK, downloadOldVersion: OK, uploadVersion: OK, listGrants: OK, createLink: OK, listLinks: OK, softDelete: OK, ...MANAGE },
  editorWithEdit: { viewMeta: OK, download: OK, listVersions: OK, downloadOldVersion: OK, uploadVersion: OK, listGrants: 403, createLink: 403, listLinks: 403, softDelete: 403, ...GRANTEE },
  editorWithView: { viewMeta: OK, download: OK, listVersions: OK, downloadOldVersion: OK, uploadVersion: 403, listGrants: 403, createLink: 403, listLinks: 403, softDelete: 403, ...GRANTEE },
  viewerWithView: { viewMeta: OK, download: OK, listVersions: OK, downloadOldVersion: OK, uploadVersion: 403, listGrants: 403, createLink: 403, listLinks: 403, softDelete: 403, ...GRANTEE },
  // Edit via a group is capped at view by the viewer role.
  viewerWithEditViaGroup: { viewMeta: OK, download: OK, listVersions: OK, downloadOldVersion: OK, uploadVersion: 403, listGrants: 403, createLink: 403, listLinks: 403, softDelete: 403, ...GRANTEE },
  editorNoAccess: { viewMeta: 404, download: 404, listVersions: 404, downloadOldVersion: 404, uploadVersion: 404, listGrants: 404, createLink: 404, listLinks: 404, softDelete: 404, ...HIDDEN },
  viewerNoAccess: { viewMeta: 404, download: 404, listVersions: 404, downloadOldVersion: 404, uploadVersion: 404, listGrants: 404, createLink: 404, listLinks: 404, softDelete: 404, ...HIDDEN },
};

async function setup(relationship: string) {
  const agents = await loginAll();
  const docId = await uploadDoc(agents.bob);
  ctx.linkId = (await agents.bob.post(`/api/documents/${docId}/links`).send({ durationMinutes: 60 })).body.id;
  ctx.aliceId = await userId('alice');
  const charlieId = await userId('charlie');
  const davidId = await userId('david');
  let actor: Agent;
  switch (relationship) {
    case 'admin': actor = agents.alice; break;
    case 'owner': actor = agents.bob; break;
    case 'editorWithEdit':
      expect((await grant(agents.alice, docId, 'user', charlieId, 'edit')).status).toBe(200);
      actor = agents.charlie; break;
    case 'editorWithView':
      expect((await grant(agents.bob, docId, 'user', charlieId, 'view')).status).toBe(200);
      actor = agents.charlie; break;
    case 'viewerWithView':
      expect((await grant(agents.bob, docId, 'user', davidId, 'view')).status).toBe(200);
      actor = agents.david; break;
    case 'viewerWithEditViaGroup': {
      const g = await agents.alice.post('/api/admin/groups').send({ name: 'Reviewers' });
      await agents.alice.post(`/api/admin/groups/${g.body.id}/members`).send({ userId: davidId });
      expect((await grant(agents.alice, docId, 'group', g.body.id, 'edit')).status).toBe(200);
      actor = agents.david; break;
    }
    case 'editorNoAccess': actor = agents.charlie; break;
    case 'viewerNoAccess': actor = agents.david; break;
    default: throw new Error(relationship);
  }
  return { agents, docId, actor };
}

describe('authorization matrix: every relationship × every action', () => {
  for (const [relationship, expected] of Object.entries(MATRIX)) {
    describe(relationship, () => {
      for (const [action, want] of Object.entries(expected)) {
        it(`${action} → ${want}`, async () => {
          const { docId, actor } = await setup(relationship);
          const res = await ACTIONS[action](actor, docId);
          if (want === OK) expect(res.status, `${relationship} ${action}`).toBeLessThan(300);
          else expect(res.status, `${relationship} ${action}`).toBe(want);
        });
      }
    });
  }
});

// Same relationships, document in the trash (deleted by its owner Bob).
const TRASH_ACTIONS: Record<string, Act> = {
  tombstone: (a, id) => a.get(`/api/documents/${id}`),
  openContent: (a, id) => a.get(`/api/documents/${id}/download`),
  versions: (a, id) => a.get(`/api/documents/${id}/versions`),
  uploadVersion: (a, id) => a.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('v2'), 'report.txt'),
  share: (a, id) => a.put(`/api/documents/${id}/grants`).send({ subjectType: 'user', subjectId: ctx.aliceId, level: 'view' }),
  restore: (a, id) => a.post(`/api/documents/${id}/restore`),
  purge: (a, id) => a.delete(`/api/documents/${id}/permanent`),
};
const T_MANAGER = { tombstone: OK, openContent: OK, versions: OK, uploadVersion: 409, share: 409, restore: OK, purge: OK };
const T_GRANTEE = { tombstone: OK, openContent: 409, versions: 409, uploadVersion: 409, share: 409, restore: 403, purge: 403 };
const T_HIDDEN = { tombstone: 404, openContent: 404, versions: 404, uploadVersion: 404, share: 404, restore: 404, purge: 404 };
const TRASH_MATRIX: Record<string, Record<string, number | typeof OK>> = {
  admin: T_MANAGER,
  owner: T_MANAGER,
  editorWithEdit: T_GRANTEE,
  editorWithView: T_GRANTEE,
  viewerWithView: T_GRANTEE,
  viewerWithEditViaGroup: T_GRANTEE,
  editorNoAccess: T_HIDDEN,
  viewerNoAccess: T_HIDDEN,
};

describe('authorization matrix on a TRASHED document', () => {
  for (const [relationship, expected] of Object.entries(TRASH_MATRIX)) {
    describe(relationship, () => {
      for (const [action, want] of Object.entries(expected)) {
        it(`${action} → ${want}`, async () => {
          const { agents, docId, actor } = await setup(relationship);
          expect((await agents.bob.delete(`/api/documents/${docId}`)).status).toBe(200);
          const res = await TRASH_ACTIONS[action](actor, docId);
          if (want === OK) expect(res.status, `${relationship} ${action}`).toBeLessThan(300);
          else expect(res.status, `${relationship} ${action}`).toBe(want);
        });
      }
    });
  }
});

describe('creating documents', () => {
  it('admins and editors can upload; viewers cannot', async () => {
    const { alice, bob, charlie, david } = await loginAll();
    await uploadDoc(alice);
    await uploadDoc(bob);
    await uploadDoc(charlie);
    const res = await david.post('/api/documents').attach('file', Buffer.from('x'), 'a.txt');
    expect(res.status).toBe(403);
  });

  it('unauthenticated requests are rejected', async () => {
    const { bob } = await loginAll();
    const id = await uploadDoc(bob);
    const { default: request } = await import('supertest');
    const { app } = await import('./helpers.js');
    expect((await request(app).get('/api/documents')).status).toBe(401);
    expect((await request(app).get(`/api/documents/${id}/download`)).status).toBe(401);
  });

  it('rejects a forged session cookie', async () => {
    const { default: request } = await import('supertest');
    const { app } = await import('./helpers.js');
    const res = await request(app).get('/api/documents').set('Cookie', 'sid=eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.');
    expect(res.status).toBe(401);
  });
});

describe('sharing rules', () => {
  it('editors can share only view access', async () => {
    const { bob } = await loginAll();
    const id = await uploadDoc(bob);
    const charlie = await userId('charlie');
    expect((await grant(bob, id, 'user', charlie, 'edit')).status).toBe(403);
    expect((await grant(bob, id, 'user', charlie, 'view')).status).toBe(200);
  });

  it('nobody can give a viewer edit access directly', async () => {
    const { alice, bob } = await loginAll();
    const id = await uploadDoc(bob);
    const david = await userId('david');
    expect((await grant(alice, id, 'user', david, 'edit')).status).toBe(403);
  });

  it('a grantee with edit cannot re-share or revoke', async () => {
    const { alice, bob, charlie } = await loginAll();
    const id = await uploadDoc(bob);
    await grant(alice, id, 'user', await userId('charlie'), 'edit');
    expect((await grant(charlie, id, 'user', await userId('david'), 'view')).status).toBe(403);
    expect((await charlie.delete(`/api/documents/${id}/grants/user/${await userId('charlie')}`)).status).toBe(403);
  });

  it('revoking a grant removes access immediately', async () => {
    const { bob, charlie } = await loginAll();
    const id = await uploadDoc(bob);
    const cid = await userId('charlie');
    await grant(bob, id, 'user', cid, 'view');
    expect((await charlie.get(`/api/documents/${id}`)).status).toBe(200);
    expect((await bob.delete(`/api/documents/${id}/grants/user/${cid}`)).status).toBe(200);
    expect((await charlie.get(`/api/documents/${id}`)).status).toBe(404);
  });

  it('the more generous grant wins (view direct + edit via group = edit)', async () => {
    const { alice, bob, charlie } = await loginAll();
    const id = await uploadDoc(bob);
    const cid = await userId('charlie');
    await grant(bob, id, 'user', cid, 'view');
    const g = await alice.post('/api/admin/groups').send({ name: 'Editors' });
    await alice.post(`/api/admin/groups/${g.body.id}/members`).send({ userId: cid });
    await grant(alice, id, 'group', g.body.id, 'edit');
    const res = await charlie.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('v2'), 'x.txt');
    expect(res.status).toBe(201);
  });
});

describe('invisible documents: lists, search, counts and guessed ids', () => {
  it("other people's documents never appear in lists, search or counts", async () => {
    const { bob, charlie, david } = await loginAll();
    await uploadDoc(bob, 'secret-salaries.csv', 'a,b\n1,2\n');
    await uploadDoc(charlie, 'charlie-notes.txt');
    for (const [agent, forbidden] of [[charlie, 'secret'], [david, 'secret'], [david, 'charlie']] as const) {
      const list = await agent.get('/api/documents');
      expect(list.body.items.some((d: { filename: string }) => d.filename.includes(forbidden))).toBe(false);
      const search = await agent.get(`/api/documents?q=${forbidden}`);
      expect(search.body.total).toBe(0);
      expect(search.body.items).toHaveLength(0);
      const byType = await agent.get('/api/documents?type=csv');
      expect(byType.body.items.some((d: { filename: string }) => d.filename.includes(forbidden))).toBe(false);
    }
  });

  it('guessed, random and malformed ids are all 404 (same as missing)', async () => {
    const { bob, charlie } = await loginAll();
    const real = await uploadDoc(bob);
    const random = new Types.ObjectId().toString();
    // Neighbouring id (ObjectIds are sequential-ish): increment the last hex digit.
    const neighbour = real.slice(0, -1) + ((parseInt(real.slice(-1), 16) + 1) % 16).toString(16);
    for (const id of [real, random, neighbour, 'not-an-id', '../../etc/passwd']) {
      for (const act of Object.values(ACTIONS)) {
        const res = await act(charlie, encodeURIComponent(id));
        expect(res.status, `id=${id}`).toBe(404);
      }
    }
  });

  it('search input is treated literally, not as a regex or operator', async () => {
    const { bob, charlie } = await loginAll();
    await uploadDoc(bob, 'private.txt');
    const res = await charlie.get('/api/documents?q=.*');
    expect(res.body.total).toBe(0);
    // Express 5's simple query parser never builds objects, so operator injection cannot widen the filter.
    const inj = await charlie.get('/api/documents?q[$ne]=x&ownerId[$ne]=x');
    expect(inj.status).toBe(200);
    expect(inj.body.total).toBe(0);
  });

  it('viewer and editor cannot reach admin endpoints', async () => {
    const { bob, david } = await loginAll();
    for (const a of [bob, david]) {
      expect((await a.get('/api/admin/users')).status).toBe(403);
      expect((await a.post('/api/admin/groups').send({ name: 'x' })).status).toBe(403);
      expect((await a.patch(`/api/admin/users/${await userId('david')}/role`).send({ role: 'admin' })).status).toBe(403);
    }
  });
});
