import mongoose from 'mongoose';
import { config } from './config.js';
import { createApp } from './app.js';
import { purgeExpiredTrash } from './documentService.js';
import { seed } from './seed.js';
import { ensureUploadDir } from './storage.js';

await mongoose.connect(config.mongoUrl);
await mongoose.connection.syncIndexes();
await ensureUploadDir();
if (config.seedOnStart) await seed();

const runPurge = () =>
  purgeExpiredTrash()
    .then((n) => n && console.log(`Purged ${n} expired trashed document(s)`))
    .catch((e) => console.error('Trash purge failed', e));
await runPurge();
setInterval(runPurge, config.purgeIntervalMs).unref();

createApp().listen(config.port, '0.0.0.0', () => {
  console.log(`API listening on http://0.0.0.0:${config.port}`);
});
