// End-to-end check of every feature THROUGH THE UI (real clicks, no API shortcuts).
// Run with the docker stack up (fresh data):  docker compose down -v && docker compose up -d --build --wait
//   node scripts/ui-e2e.mjs        (needs: npm i playwright && npx playwright install chromium)
import { chromium } from 'playwright';
const BASE = process.env.BASE ?? 'http://localhost:8080';
const results = [];
const check = (ok, msg) => { results.push([ok, msg]); console.log(ok ? '  PASS' : '  FAIL', msg); };
const browser = await chromium.launch();

async function session(email) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  if (email) {
    await page.goto(`${BASE}/login`);
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', 'Password123!');
    await page.click('button.btn.primary');
    await page.waitForURL((u) => !u.pathname.includes('login'));
  }
  return page;
}
// Only VISIBLE matches count (a hidden <option> with the same text must not satisfy a check).
const visible = (page, text, timeout = 4000) => page.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor({ timeout }).then(() => true, () => false);
const gone = (page, text, timeout = 4000) => page.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor({ state: 'detached', timeout }).then(() => true, () => false);
async function pickOption(page, selectSelector, includes) {
  const value = await page.$eval(selectSelector, (s, inc) => [...s.options].find((o) => o.textContent.includes(inc))?.value, includes);
  if (!value) return false;
  await page.selectOption(selectSelector, value);
  return true;
}
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });

console.log('4.1 Documents');
const bob = await session('bob@example.com');
await bob.goto(`${BASE}/documents`);
await bob.setInputFiles('input[type=file]', file('report.txt', 'hello from version one'));
check(await visible(bob, 'report.txt'), 'editor uploads a TXT through the UI');
await bob.setInputFiles('input[type=file]', file('virus.exe', 'MZ'));
check(await visible(bob, 'Only PDF, CSV and TXT'), 'disallowed type rejected with a clear message');
await bob.reload();
check(await visible(bob, 'report.txt') && (await visible(bob, 'Bob')), 'session and data persist across a page refresh');
await bob.fill('input[aria-label="Search"]', 'zzz-nothing');
check(await gone(bob, 'report.txt'), 'search hides non-matching documents (empty state)');
await bob.fill('input[aria-label="Search"]', 'repo');
check(await visible(bob, 'report.txt'), 'search by filename finds the document');
await bob.selectOption('select[aria-label="File type"]', 'pdf');
check(await gone(bob, 'report.txt'), 'type filter PDF hides the TXT');
await bob.selectOption('select[aria-label="File type"]', '');

console.log('4.3 Versions');
await bob.getByRole('link', { name: 'report.txt' }).first().click();
await bob.waitForURL(/\/documents\/[0-9a-f]{24}/);
const docUrl = bob.url();
await bob.getByText('Version history').waitFor(); // detail page rendered (else the list page's file input is still there)
await bob.setInputFiles('input[type=file]', file('report.txt', 'version two!'));
check(await visible(bob, 'v2'), 'new version uploaded from the detail page, v2 in history');
check(await visible(bob, 'version two!'), 'preview shows the current version');

console.log('4.2 Sharing');
const editOffered = await bob.$eval('select[aria-label="Access level"]', (s) => [...s.options].some((o) => o.value === 'edit' && !o.disabled));
check(!editOffered, 'editor is not offered "Can edit" when sharing');
check(await pickOption(bob, 'select[aria-label="Share with"]', 'David'), 'David is in the share picker');
await bob.getByRole('button', { name: 'Share', exact: true }).click();
check(await visible(bob, 'David (viewer)'), 'shared with David (view)');

const david = await session('david@example.com');
await david.goto(`${BASE}/documents`);
check(await visible(david, 'report.txt'), 'viewer sees the shared document');
await david.goto(docUrl);
await visible(david, 'Version history');
check(!(await visible(david, 'Upload new version', 1500)), 'viewer has no upload-version button');
check(!(await visible(david, 'Delete', 1000)) && !(await visible(david, 'Create link', 1000)), 'viewer has no delete / link controls');
check(await visible(david, 'Upload document', 1000) === false, 'viewer has no upload button');

console.log('5.2 Temporary links');
await bob.selectOption('select[aria-label="Duration"]', '15');
await bob.getByRole('button', { name: 'Create link' }).click();
await bob.waitForSelector('input[aria-label="Share link"]');
const linkUrl = await bob.inputValue('input[aria-label="Share link"]');
check(/\/share\/[A-Za-z0-9_-]{40,}/.test(linkUrl), 'link created with a long random token');
const anon = await session(null);
await anon.goto(linkUrl);
check(await visible(anon, 'version two!'), 'anonymous person views the document through the link');
check(await visible(anon, 'Expires in'), 'countdown shown');
check(!(await visible(anon, 'Download', 800)), 'no download / edit controls on the link page');
check(await visible(bob, 'End now'), 'creator sees the active link');
await bob.getByRole('button', { name: 'End now' }).first().click();
check(await visible(anon, 'expired', 14000), 'open viewer loses access after the link is ended early (≤10 s poll)');
check(!(await visible(anon, 'version two!', 500)), 'content discarded from the page');

console.log('5.3 Role change while signed in');
const charlie = await session('charlie@example.com');
await charlie.goto(`${BASE}/documents`);
check(await visible(charlie, 'Upload document'), 'Charlie (editor) has an upload button');
const alice = await session('alice@example.com');
await alice.goto(`${BASE}/admin`);
const charlieRow = alice.locator('tr', { hasText: 'Charlie' });
await charlieRow.locator('select').selectOption('viewer');
check(await visible(alice, 'Charlie is now viewer'), 'admin changes Charlie to viewer in the UI');
const r = await charlie.request.post(`${BASE}/api/documents`, { multipart: { file: file('x.txt', 'x') } });
check(r.status() === 403, `Charlie's very next upload (same session) is refused: ${r.status()}`);
await charlie.goto(`${BASE}/documents`);
check(!(await visible(charlie, 'Upload document', 1500)), 'Charlie\'s UI drops the upload button on next navigation');
await charlieRow.locator('select').selectOption('editor');
await visible(alice, 'Charlie is now editor');

console.log('5.4 Groups');
await alice.reload();
await alice.waitForSelector('input[aria-label="New group name"]');
await alice.fill('input[aria-label="New group name"]', 'Finance');
await alice.getByRole('button', { name: 'Create' }).click();
check(await visible(alice, 'Finance'), 'admin creates a group');
check(await pickOption(alice, 'select[aria-label="Add member to Finance"]', 'Charlie'), 'Charlie selectable as member');
await alice.locator('.card', { hasText: 'Finance' }).getByRole('button', { name: 'Add' }).click();
await alice.waitForTimeout(800);
await bob.reload();
await bob.waitForSelector('select[aria-label="Share with"]');
await bob.waitForFunction(() => [...document.querySelectorAll('select[aria-label="Share with"] option')].some((o) => o.textContent.includes('Finance')));
check(await pickOption(bob, 'select[aria-label="Share with"]', 'Finance'), 'group appears in the share picker');
await bob.getByRole('button', { name: 'Share', exact: true }).click();
check(await visible(bob, 'Finance'), 'document shared with the group');
await charlie.goto(`${BASE}/documents`);
check(await visible(charlie, 'report.txt'), 'group member sees the document');
await alice.reload();
await alice.getByText('Finance').filter({ visible: true }).first().waitFor();
await alice.locator('.card', { hasText: 'Finance' }).locator('li', { hasText: 'Charlie' }).getByRole('button', { name: 'Remove' }).click();
await alice.waitForTimeout(800);
await charlie.goto(`${BASE}/documents`);
check(await gone(charlie, 'report.txt'), 'removed from group → access gone immediately');
await charlie.goto(docUrl);
check(await visible(charlie, 'Not found'), 'direct URL now shows Not found');

console.log('5.1 Trash');
await bob.goto(docUrl);
await bob.getByText('Version history').waitFor();
await bob.getByRole('button', { name: 'Delete', exact: true }).click();
await bob.waitForURL(/\/documents$/);
await david.goto(`${BASE}/documents`);
check(await visible(david, 'Deleted by Bob'), 'viewer sees tombstone: name, who deleted, when');
await david.goto(docUrl);
check(!(await visible(david, 'version two!', 1500)), 'viewer cannot open trashed content');
await bob.goto(`${BASE}/trash`);
check(await visible(bob, 'report.txt'), 'owner sees it in Trash');
await bob.getByRole('button', { name: 'Restore' }).first().click();
await bob.waitForTimeout(800);
await david.goto(docUrl);
check(await visible(david, 'version two!'), 'restore brings back content and sharing for David');
await bob.goto(docUrl);
check(await visible(bob, 'v1') && (await visible(bob, 'v2')), 'restore keeps both versions');
await bob.getByText('Version history').waitFor();
await bob.getByRole('button', { name: 'Delete', exact: true }).click();
await bob.waitForURL(/\/documents$/);
await bob.goto(`${BASE}/trash`);
await bob.getByRole('button', { name: 'Delete forever' }).first().click();
check(await gone(bob, 'report.txt'), 'permanent delete removes it from trash');
await david.goto(`${BASE}/documents`);
check(await gone(david, 'report.txt'), 'after purge nothing remains for David');

await browser.close();
const failed = results.filter(([ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} UI checks passed`);
process.exit(failed.length ? 1 : 0);
