import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { app, grant, login, loginAll, uploadDoc, useDatabase, userId } from './helpers.js';
import { DocumentModel, ShareLink, Version } from '../src/models.js';
import { purgeExpiredTrash } from '../src/documentService.js';
import { config } from '../src/config.js';

useDatabase();
afterEach(() => vi.useRealTimers());

const DAY = 24 * 60 * 60 * 1000;

describe('file validation', () => {
  it('accepts pdf/csv/txt and rejects anything else with a clear message', async () => {
    const { bob } = await loginAll();
    await uploadDoc(bob, 'a.pdf', '%PDF-1.4\n...');
    await uploadDoc(bob, 'a.csv', 'x,y\n1,2\n');
    await uploadDoc(bob, 'a.txt', 'hello');
    const exe = await bob.post('/api/documents').attach('file', Buffer.from('MZ'), 'evil.exe');
    expect(exe.status).toBe(415);
    expect(exe.body.error).toMatch(/Only PDF, CSV and TXT/);
    const fakePdf = await bob.post('/api/documents').attach('file', Buffer.from('<html>'), 'fake.pdf');
    expect(fakePdf.status).toBe(415);
    const binTxt = await bob.post('/api/documents').attach('file', Buffer.from([0, 1, 2, 3]), 'bin.txt');
    expect(binTxt.status).toBe(415);
  });

  it('rejects files over 5 MB', async () => {
    const { bob } = await loginAll();
    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 'a');
    const res = await bob.post('/api/documents').attach('file', big, 'big.txt');
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/5 MB/);
  });

  it('stores metadata: filename, owner, type, size, dates', async () => {
    const { bob } = await loginAll();
    const id = await uploadDoc(bob, 'budget.csv', 'a,b\n1,2\n');
    const res = await bob.get(`/api/documents/${id}`);
    expect(res.body).toMatchObject({ filename: 'budget.csv', fileType: 'csv', ownerName: 'Bob', size: 8, currentVersion: 1 });
    expect(res.body.createdAt).toBeTruthy();
    expect(res.body.updatedAt).toBeTruthy();
  });

  it('a new version must keep the same file type', async () => {
    const { bob } = await loginAll();
    const id = await uploadDoc(bob, 'a.txt');
    const res = await bob.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('a,b'), 'a.csv');
    expect(res.status).toBe(415);
  });
});

describe('versions', () => {
  it('keeps earlier versions with uploader, date and size; earlier versions downloadable', async () => {
    const { alice, bob, charlie } = await loginAll();
    const id = await uploadDoc(bob, 'notes.txt', 'version one');
    await grant(alice, id, 'user', await userId('charlie'), 'edit');
    expect((await charlie.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('v2!'), 'notes.txt')).status).toBe(201);
    const hist = await bob.get(`/api/documents/${id}/versions`);
    expect(hist.body.items.map((v: { number: number; uploadedByName: string; size: number }) => [v.number, v.uploadedByName, v.size])).toEqual([
      [2, 'Charlie', 3],
      [1, 'Bob', 11],
    ]);
    expect((await bob.get(`/api/documents/${id}/versions/1/download`)).text).toBe('version one');
    expect((await bob.get(`/api/documents/${id}/download`)).text).toBe('v2!');
  });

  it('simultaneous new-version uploads: both are kept, numbers are unique, no file is lost or orphaned', async () => {
    const { bob } = await loginAll();
    const id = await uploadDoc(bob, 'race.txt', 'v1');
    const N = 8;
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        bob.post(`/api/documents/${id}/versions`).attach('file', Buffer.from(`content-${i}`), 'race.txt'),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const numbers = results.map((r) => r.body.number).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: N }, (_, i) => i + 2));
    const versions = await Version.find({ documentId: id }).lean();
    expect(versions).toHaveLength(N + 1);
    // Every uploaded content exists exactly once, and every file referenced exists on disk.
    const contents = await Promise.all(versions.map((v) => fs.readFile(path.join(config.uploadDir, v.storageKey), 'utf8')));
    for (let i = 0; i < N; i++) expect(contents.filter((c) => c === `content-${i}`)).toHaveLength(1);
    const doc = await DocumentModel.findById(id).lean();
    expect(doc!.currentVersion).toBe(N + 1);
    expect(doc!.versionCounter).toBe(N + 1);
  });
});

describe('soft delete, trash and restore', () => {
  async function sharedTrashedDoc() {
    const agents = await loginAll();
    const id = await uploadDoc(agents.bob, 'plan.txt');
    await grant(agents.bob, id, 'user', await userId('david'), 'view');
    await grant(agents.alice, id, 'user', await userId('charlie'), 'edit');
    await agents.bob.post(`/api/documents/${id}/links`).send({ durationMinutes: 60 });
    await agents.bob.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('v2'), 'plan.txt');
    expect((await agents.bob.delete(`/api/documents/${id}`)).status).toBe(200);
    return { ...agents, id };
  }

  it('grantees see only a tombstone (name, who deleted, when) and cannot open it', async () => {
    const { charlie, david, id } = await sharedTrashedDoc();
    for (const a of [charlie, david]) {
      const list = await a.get('/api/documents');
      const row = list.body.items.find((d: { id: string }) => d.id === id);
      expect(row).toMatchObject({ filename: 'plan.txt', tombstone: true, deleted: true, deletedByName: 'Bob' });
      expect(row.deletedAt).toBeTruthy();
      expect(row.ownerName).toBeUndefined();
      expect((await a.get(`/api/documents/${id}/download`)).status).toBe(409);
      expect((await a.get(`/api/documents/${id}/versions`)).status).toBe(409);
      expect((await a.post(`/api/documents/${id}/restore`)).status).toBe(403);
      expect((await a.delete(`/api/documents/${id}/permanent`)).status).toBe(403);
    }
  });

  it('owner and admin can see trashed content, restore and purge; others cannot see it in trash', async () => {
    const { alice, bob, charlie, id } = await sharedTrashedDoc();
    expect((await bob.get('/api/documents/trash')).body.items.map((d: { id: string }) => d.id)).toContain(id);
    expect((await alice.get('/api/documents/trash')).body.items.map((d: { id: string }) => d.id)).toContain(id);
    expect((await charlie.get('/api/documents/trash')).body.items).toHaveLength(0);
    expect((await bob.get(`/api/documents/${id}/download`)).text).toBe('v2');
    expect((await alice.get(`/api/documents/${id}/versions/1/download`)).status).toBe(200);
  });

  it('restore brings back versions, sharing and links exactly as they were', async () => {
    const { bob, charlie, david, id } = await sharedTrashedDoc();
    const before = await DocumentModel.findById(id).lean();
    expect((await bob.post(`/api/documents/${id}/restore`)).status).toBe(200);
    const after = await DocumentModel.findById(id).lean();
    expect(after!.grants).toEqual(before!.grants);
    expect((await bob.get(`/api/documents/${id}/versions`)).body.items).toHaveLength(2);
    expect((await david.get(`/api/documents/${id}/download`)).status).toBe(200);
    expect((await charlie.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('v3'), 'plan.txt')).status).toBe(201);
    expect((await bob.get(`/api/documents/${id}/links`)).body.items).toHaveLength(1);
  });

  it('trashed documents cannot be changed or shared until restored', async () => {
    const { bob, id } = await sharedTrashedDoc();
    expect((await bob.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('x'), 'plan.txt')).status).toBe(409);
    expect((await bob.post(`/api/documents/${id}/links`).send({ durationMinutes: 15 })).status).toBe(409);
  });

  it('permanent delete removes versions, links and files', async () => {
    const { bob, id } = await sharedTrashedDoc();
    const keys = (await Version.find({ documentId: id }).lean()).map((v) => v.storageKey);
    expect((await bob.delete(`/api/documents/${id}/permanent`)).status).toBe(200);
    expect(await DocumentModel.exists({ _id: id })).toBeNull();
    expect(await Version.countDocuments({ documentId: id })).toBe(0);
    expect(await ShareLink.countDocuments({ documentId: id })).toBe(0);
    for (const k of keys) await expect(fs.access(path.join(config.uploadDir, k))).rejects.toThrow();
    expect((await bob.get(`/api/documents/${id}`)).status).toBe(404);
  });

  it('trash older than 7 days is purged automatically, newer trash is kept', async () => {
    const { bob, id } = await sharedTrashedDoc();
    const fresh = await uploadDoc(bob, 'fresh.txt');
    await bob.delete(`/api/documents/${fresh}`);
    await DocumentModel.updateOne({ _id: id }, { $set: { deletedAt: new Date(Date.now() - 7 * DAY - 1000) } });
    expect(await purgeExpiredTrash()).toBe(1);
    expect(await DocumentModel.exists({ _id: id })).toBeNull();
    expect(await DocumentModel.exists({ _id: fresh })).not.toBeNull();
  });

  it('editors with edit grant cannot delete; viewers can never delete', async () => {
    const { alice, bob, charlie, david } = await loginAll();
    const id = await uploadDoc(bob);
    await grant(alice, id, 'user', await userId('charlie'), 'edit');
    await grant(bob, id, 'user', await userId('david'), 'view');
    expect((await charlie.delete(`/api/documents/${id}`)).status).toBe(403);
    expect((await david.delete(`/api/documents/${id}`)).status).toBe(403);
  });
});

describe('temporary view-only links', () => {
  async function makeLink(minutes = 15) {
    const agents = await loginAll();
    const id = await uploadDoc(agents.bob, 'link.txt', 'shared content');
    const res = await agents.bob.post(`/api/documents/${id}/links`).send({ durationMinutes: minutes });
    expect(res.status).toBe(201);
    return { ...agents, id, token: res.body.token as string, linkId: res.body.id as string };
  }

  it('anonymous person can view the content through the link and nothing else', async () => {
    const { token, id } = await makeLink();
    const anon = request(app);
    const meta = await anon.get(`/api/public/links/${token}`);
    expect(meta.status).toBe(200);
    expect(meta.body.filename).toBe('link.txt');
    const content = await anon.get(`/api/public/links/${token}/content`);
    expect(content.text).toBe('shared content');
    expect(content.headers['content-disposition']).toMatch(/^inline/);
    expect(content.headers['cache-control']).toMatch(/no-store/);
    // The token is not a session: no other API works.
    expect((await anon.get('/api/documents')).status).toBe(401);
    expect((await anon.get(`/api/documents/${id}`).set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect((await anon.get(`/api/documents/${id}`).set('Cookie', `sid=${token}`)).status).toBe(401);
  });

  it('the raw token is not stored in the database', async () => {
    const { token } = await makeLink();
    const links = await ShareLink.find().lean();
    expect(JSON.stringify(links)).not.toContain(token);
  });

  it('expires after the chosen duration, even for someone already viewing', async () => {
    const { token } = await makeLink(15);
    const anon = request(app);
    expect((await anon.get(`/api/public/links/${token}/content`)).status).toBe(200);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 15 * 60 * 1000 + 1000);
    const meta = await anon.get(`/api/public/links/${token}`);
    expect(meta.status).toBe(410);
    expect(meta.body.code).toBe('expired');
    expect((await anon.get(`/api/public/links/${token}/content`)).status).toBe(410);
  });

  it('creator can see active links and end one early', async () => {
    const { bob, id, token, linkId } = await makeLink(60);
    expect((await bob.get(`/api/documents/${id}/links`)).body.items.map((l: { id: string }) => l.id)).toEqual([linkId]);
    expect((await bob.delete(`/api/documents/${id}/links/${linkId}`)).status).toBe(200);
    expect((await request(app).get(`/api/public/links/${token}/content`)).status).toBe(410);
    expect((await bob.get(`/api/documents/${id}/links`)).body.items).toHaveLength(0);
  });

  it('link stops working while the document is in trash', async () => {
    const { bob, id, token } = await makeLink(60);
    await bob.delete(`/api/documents/${id}`);
    expect((await request(app).get(`/api/public/links/${token}`)).status).toBe(410);
    await bob.post(`/api/documents/${id}/restore`);
    expect((await request(app).get(`/api/public/links/${token}`)).status).toBe(200);
  });

  it('only owner/admin can create links; random tokens are 404', async () => {
    const { alice, charlie, david, id } = await makeLink();
    await grant(alice, id, 'user', await userId('charlie'), 'edit');
    expect((await charlie.post(`/api/documents/${id}/links`).send({ durationMinutes: 15 })).status).toBe(403);
    expect((await david.post(`/api/documents/${id}/links`).send({ durationMinutes: 15 })).status).toBe(404);
    expect((await alice.post(`/api/documents/${id}/links`).send({ durationMinutes: 15 })).status).toBe(201);
    expect((await request(app).get(`/api/public/links/${'x'.repeat(43)}`)).status).toBe(404);
  });

  it('a link to one document cannot be used to reach another', async () => {
    const { bob, token } = await makeLink();
    const other = await uploadDoc(bob, 'other.txt', 'other secret');
    const res = await request(app).get(`/api/public/links/${token}/content?documentId=${other}`);
    expect(res.text).toBe('shared content');
  });
});

describe('role changes take effect immediately', () => {
  it('a signed-in editor demoted to viewer loses upload/delete on the very next request', async () => {
    const { alice, bob } = await loginAll();
    const id = await uploadDoc(bob);
    const bobId = await userId('bob');
    expect((await alice.patch(`/api/admin/users/${bobId}/role`).send({ role: 'viewer' })).status).toBe(200);
    // Same session cookie, no re-login.
    expect((await bob.post('/api/documents').attach('file', Buffer.from('x'), 'n.txt')).status).toBe(403);
    expect((await bob.delete(`/api/documents/${id}`)).status).toBe(403);
    expect((await bob.post(`/api/documents/${id}/links`).send({ durationMinutes: 15 })).status).toBe(403);
    expect((await bob.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('x'), 'n.txt')).status).toBe(403);
    expect((await bob.put(`/api/documents/${id}/grants`).send({ subjectType: 'user', subjectId: await userId('david'), level: 'view' })).status).toBe(403);
    expect((await bob.get(`/api/documents/${id}/download`)).status).toBe(200); // still owns it, can view
    expect((await bob.get('/api/auth/me')).body.user.role).toBe('viewer');
  });

  it('an edit grant is capped immediately when the grantee becomes a viewer', async () => {
    const { alice, bob, charlie } = await loginAll();
    const id = await uploadDoc(bob);
    await grant(alice, id, 'user', await userId('charlie'), 'edit');
    expect((await charlie.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('a'), 'x.txt')).status).toBe(201);
    await alice.patch(`/api/admin/users/${await userId('charlie')}/role`).send({ role: 'viewer' });
    expect((await charlie.post(`/api/documents/${id}/versions`).attach('file', Buffer.from('b'), 'x.txt')).status).toBe(403);
  });

  it('a promoted viewer gains abilities immediately', async () => {
    const { alice, david } = await loginAll();
    expect((await david.post('/api/documents').attach('file', Buffer.from('x'), 'n.txt')).status).toBe(403);
    await alice.patch(`/api/admin/users/${await userId('david')}/role`).send({ role: 'editor' });
    expect((await david.post('/api/documents').attach('file', Buffer.from('x'), 'n.txt')).status).toBe(201);
  });

  it('only admins can change roles, and an admin cannot change their own role', async () => {
    const { alice, bob } = await loginAll();
    expect((await bob.patch(`/api/admin/users/${await userId('bob')}/role`).send({ role: 'admin' })).status).toBe(403);
    expect((await alice.patch(`/api/admin/users/${await userId('alice')}/role`).send({ role: 'viewer' })).status).toBe(400);
    expect((await alice.patch(`/api/admin/users/${await userId('bob')}/role`).send({ role: 'superuser' })).status).toBe(400);
  });
});

describe('groups', () => {
  async function groupWith(member: 'charlie' | 'david') {
    const agents = await loginAll();
    const g = await agents.alice.post('/api/admin/groups').send({ name: 'Finance' });
    expect(g.status).toBe(201);
    await agents.alice.post(`/api/admin/groups/${g.body.id}/members`).send({ userId: await userId(member) });
    return { ...agents, groupId: g.body.id as string };
  }

  it('sharing with a group gives its members access', async () => {
    const { bob, charlie, groupId } = await groupWith('charlie');
    const id = await uploadDoc(bob, 'q3.txt');
    expect((await charlie.get('/api/documents')).body.total).toBe(0);
    await grant(bob, id, 'group', groupId, 'view');
    expect((await charlie.get('/api/documents')).body.items.map((d: { id: string }) => d.id)).toEqual([id]);
  });

  it('removing someone from a group removes that access straight away', async () => {
    const { alice, bob, charlie, groupId } = await groupWith('charlie');
    const id = await uploadDoc(bob, 'q3.txt');
    await grant(bob, id, 'group', groupId, 'view');
    expect((await charlie.get(`/api/documents/${id}`)).status).toBe(200);
    await alice.delete(`/api/admin/groups/${groupId}/members/${await userId('charlie')}`);
    expect((await charlie.get(`/api/documents/${id}`)).status).toBe(404);
    expect((await charlie.get('/api/documents')).body.total).toBe(0);
  });

  it('removal from a group keeps access granted directly', async () => {
    const { alice, bob, charlie, groupId } = await groupWith('charlie');
    const id = await uploadDoc(bob, 'q3.txt');
    await grant(bob, id, 'group', groupId, 'view');
    await grant(bob, id, 'user', await userId('charlie'), 'view');
    await alice.delete(`/api/admin/groups/${groupId}/members/${await userId('charlie')}`);
    expect((await charlie.get(`/api/documents/${id}`)).status).toBe(200);
  });

  it('deleting a group removes its grants everywhere', async () => {
    const { alice, bob, charlie, groupId } = await groupWith('charlie');
    const id = await uploadDoc(bob, 'q3.txt');
    await grant(bob, id, 'group', groupId, 'view');
    await alice.delete(`/api/admin/groups/${groupId}`);
    expect((await charlie.get(`/api/documents/${id}`)).status).toBe(404);
    expect((await DocumentModel.findById(id).lean())!.grants).toHaveLength(0);
  });

  it('only admins manage groups', async () => {
    const { bob, groupId } = await groupWith('charlie');
    expect((await bob.post(`/api/admin/groups/${groupId}/members`).send({ userId: await userId('bob') })).status).toBe(403);
  });
});

describe('session', () => {
  it('logout ends the session', async () => {
    const bob = await login('bob');
    expect((await bob.get('/api/auth/me')).status).toBe(200);
    await bob.post('/api/auth/logout');
    expect((await bob.get('/api/auth/me')).status).toBe(401);
  });

  it('wrong password is rejected without revealing which part was wrong', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'bob@example.com', password: 'nope' });
    expect(res.status).toBe(401);
    const res2 = await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'nope' });
    expect(res2.body.error).toBe(res.body.error);
  });
});
