import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { User, type Role } from './models.js';

export const DEMO_PASSWORD = 'Password123!';

export const DEMO_USERS: { name: string; email: string; role: Role }[] = [
  { name: 'Alice', email: 'alice@example.com', role: 'admin' },
  { name: 'Bob', email: 'bob@example.com', role: 'editor' },
  { name: 'Charlie', email: 'charlie@example.com', role: 'editor' },
  { name: 'David', email: 'david@example.com', role: 'viewer' },
];

/** Idempotent: creates the demo users if they are missing and never overwrites existing ones. */
export async function seed() {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  for (const u of DEMO_USERS) {
    await User.updateOne({ email: u.email }, { $setOnInsert: { ...u, passwordHash: hash } }, { upsert: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { config } = await import('./config.js');
  await mongoose.connect(config.mongoUrl);
  await seed();
  console.log('Seeded demo users:', DEMO_USERS.map((u) => `${u.email} (${u.role})`).join(', '));
  await mongoose.disconnect();
}
