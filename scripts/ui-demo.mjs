// Headless UI walkthrough that produces docs/screenshots. Run from the repo root with the docker stack up:
//   npm i -g playwright && npx playwright install chromium && node scripts/ui-demo.mjs docs/screenshots
import { chromium } from 'playwright';
import { execSync } from 'node:child_process';
const BASE = 'http://localhost:8080';
const OUT = process.argv[2];
const shot = async (page, name) => { await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); console.log('shot', name); };
const browser = await chromium.launch();
const errors = [];
async function ctxFor(email, viewport = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && errors.push(`${email}: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`${email} pageerror: ${e.message}`));
  if (email) {
    await page.goto(`${BASE}/login`);
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', 'Password123!');
    await page.click('button.btn.primary');
    await page.waitForURL((u) => !u.pathname.includes('login'));
  }
  return { ctx, page };
}
const api = (page, method, url, data) => page.request.fetch(`${BASE}${url}`, { method, data }).then(async (r) => ({ status: r.status(), body: await r.json().catch(() => null) }));

// 1. login
{ const { page, ctx } = await ctxFor(null); await page.goto(`${BASE}/login`); await shot(page, '01-login'); await ctx.close(); }

const bob = await ctxFor('bob@example.com');
const ids = await api(bob.page, 'GET', '/api/auth/me');
// Uploads through the UI
await bob.page.goto(`${BASE}/documents`);
const file = (name, mimeType, text) => ({ name, mimeType, buffer: Buffer.from(text) });
await bob.page.setInputFiles('input[type=file]', file('q3-sales.csv', 'text/csv', 'region,revenue,units\nNorth,120000,340\nSouth,98000,280\nEast,143000,410\nWest,87000,250\n'));
await bob.page.waitForTimeout(800);
await bob.page.setInputFiles('input[type=file]', file('meeting-notes.txt', 'text/plain', 'Kickoff notes\n- Scope agreed\n- Next review Friday\n'));
await bob.page.waitForTimeout(800);
await bob.page.setInputFiles('input[type=file]', file('contract.pdf', 'application/pdf', '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'));
await bob.page.waitForTimeout(800);
await shot(bob.page, '02-bob-documents');
await bob.page.setInputFiles('input[type=file]', file('malware.exe', 'application/octet-stream', 'MZ'));
await shot(bob.page, '03-reject-exe');

const list = (await api(bob.page, 'GET', '/api/documents')).body.items;
const csv = list.find((d) => d.filename === 'q3-sales.csv');
const notes = list.find((d) => d.filename === 'meeting-notes.txt');
const dir = (await api(bob.page, 'GET', '/api/directory')).body;
const uid = (n) => dir.users.find((u) => u.name === n).id;
console.log('grant', (await api(bob.page, 'PUT', `/api/documents/${csv.id}/grants`, { subjectType: 'user', subjectId: uid('David'), level: 'view' })).status);
console.log('grant', (await api(bob.page, 'PUT', `/api/documents/${csv.id}/grants`, { subjectType: 'user', subjectId: uid('Charlie'), level: 'view' })).status);
console.log('edit by editor', (await api(bob.page, 'PUT', `/api/documents/${csv.id}/grants`, { subjectType: 'user', subjectId: uid('Charlie'), level: 'edit' })).status);
// new version through API so history has 2 entries
await bob.page.request.post(`${BASE}/api/documents/${csv.id}/versions`, { multipart: { file: { name: 'q3-sales.csv', mimeType: 'text/csv', buffer: Buffer.from('region,revenue,units\nNorth,125000,350\nSouth,98000,280\n') } } });
await bob.page.goto(`${BASE}/documents/${csv.id}`);
await shot(bob.page, '04-detail-versions-sharing');

// temp link with short expiry
const link = (await api(bob.page, 'POST', `/api/documents/${csv.id}/links`, { durationMinutes: 15 })).body;
execSync(`docker compose -f docker-compose.yml exec -T mongo mongosh sdw --quiet --eval 'db.sharelinks.updateOne({_id:ObjectId("${link.id}")},{$set:{expiresAt:new Date(Date.now()+20000)}})'`);
const anon = await ctxFor(null);
await anon.page.goto(`${BASE}${link.path}`);
await shot(anon.page, '05-share-link-viewing');
await bob.page.goto(`${BASE}/documents/${csv.id}`);
await shot(bob.page, '06-active-links');
await anon.page.waitForTimeout(21000);
await shot(anon.page, '07-share-link-expired');
console.log('expired content status', (await anon.page.request.get(`${BASE}/api/public/links/${link.token}/content`)).status());

// David: restricted
const david = await ctxFor('david@example.com');
await david.page.goto(`${BASE}/documents`);
await shot(david.page, '08-david-viewer-list');
await david.page.goto(`${BASE}/documents/${notes.id}`);
await shot(david.page, '09-david-denied-not-shared');
console.log('david upload', (await david.page.request.post(`${BASE}/api/documents`, { multipart: { file: { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') } } })).status());

// Trash & restore
await api(bob.page, 'DELETE', `/api/documents/${csv.id}`);
await david.page.goto(`${BASE}/documents`);
await shot(david.page, '10-david-sees-tombstone');
await bob.page.goto(`${BASE}/trash`);
await shot(bob.page, '11-bob-trash');
await api(bob.page, 'POST', `/api/documents/${csv.id}/restore`);
await david.page.goto(`${BASE}/documents`);
await shot(david.page, '12-after-restore-david');

// Admin
const alice = await ctxFor('alice@example.com');
await api(alice.page, 'POST', '/api/admin/groups', { name: 'Finance' });
await alice.page.goto(`${BASE}/admin`);
await shot(alice.page, '13-admin');

// Mobile
const mob = await ctxFor('bob@example.com', { width: 375, height: 760 });
await mob.page.goto(`${BASE}/documents`);
await shot(mob.page, '14-mobile');
await mob.page.goto(`${BASE}/documents/${csv.id}`);
await shot(mob.page, '15-mobile-detail');
console.log('ERRORS', JSON.stringify(errors, null, 1));
await browser.close();
