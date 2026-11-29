import { afterAll, beforeAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { DocumentModel, Group, ShareLink, User, Version } from '../src/models.js';
import { DEMO_PASSWORD, seed } from '../src/seed.js';

export const app = createApp();
let mongo: MongoMemoryServer | undefined;

/** Uses MONGO_URL_TEST if provided (e.g. a docker mongo), otherwise an in-memory MongoDB. */
export function useDatabase() {
  beforeAll(async () => {
    let url = process.env.MONGO_URL_TEST;
    if (!url) {
      mongo = await MongoMemoryServer.create();
      url = mongo.getUri();
    }
    await mongoose.connect(url, { dbName: `sdw_test_${Date.now()}` });
    await mongoose.connection.syncIndexes();
  });
  beforeEach(async () => {
    await Promise.all([User, Group, DocumentModel, Version, ShareLink].map((m) => m.deleteMany({})));
    await seed();
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await mongo?.stop();
  });
}

export type Who = 'alice' | 'bob' | 'charlie' | 'david';

export async function login(who: Who) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email: `${who}@example.com`, password: DEMO_PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${who}: ${res.status}`);
  return agent;
}

export async function loginAll() {
  const [alice, bob, charlie, david] = await Promise.all([login('alice'), login('bob'), login('charlie'), login('david')]);
  return { alice, bob, charlie, david };
}

export async function userId(who: Who) {
  const u = await User.findOne({ email: `${who}@example.com` });
  return String(u!._id);
}

export type Agent = ReturnType<typeof request.agent>;

export async function uploadDoc(agent: Agent, name = 'report.txt', content: string | Buffer = 'hello world') {
  const res = await agent.post('/api/documents').attach('file', Buffer.from(content), name);
  if (res.status !== 201) throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.id as string;
}

export async function grant(agent: Agent, docId: string, subjectType: 'user' | 'group', subjectId: string, level: 'view' | 'edit') {
  return agent.put(`/api/documents/${docId}/grants`).send({ subjectType, subjectId, level });
}
