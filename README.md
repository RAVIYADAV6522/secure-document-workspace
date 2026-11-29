# Secure Document Workspace

Datastride full-stack assessment. People upload, version and share PDF, CSV and TXT documents. What each person can do depends on their **role** and the **permissions on each document**. Every access decision is made on the server.

**Stack:** React 19 + Vite (TypeScript) · Express 5 (TypeScript) · MongoDB 7 (Mongoose) · files on local disk · Vitest + Supertest + mongodb-memory-server.

- Design: **[ARCHITECTURE.md](ARCHITECTURE.md)** (the 10 questions plus diagrams)
- Decisions, AI usage and verification: **[docs/DECISIONS.md](docs/DECISIONS.md)**
- Threat model and known limitations: below

---

## Run it

### Option A: Docker (one command)

```bash
docker compose up --build
```

Then open **http://localhost:8080**. This starts MongoDB, the API (it seeds the demo users on first start) and the web app (nginx serving the SPA and proxying `/api`). No `.env` is needed. If `JWT_SECRET` is not set, the API generates a random one at startup, so no secret is stored in any file. To use a fixed secret, copy `.env.example` to `.env` and set `JWT_SECRET`.

Reset all data: `docker compose down -v`.

### Option B: Local development

Requires Node 20+ and a MongoDB on `localhost:27017` (for example `docker run -d -p 27017:27017 mongo:7`).

```bash
cd server
cp .env.example .env              # then set JWT_SECRET to a long random string
npm install
npm run seed                      # creates the four demo users (idempotent)
npm run dev                       # API on http://localhost:4000

cd ../client
npm install
API_URL=http://localhost:4000 npm run dev   # UI on http://localhost:5173 (proxies /api)
```

### Tests (one command)

```bash
cd server && npm install && npm test
```

This runs **123 tests** against an in-memory MongoDB, so it needs no setup. (The first run downloads a MongoDB binary. Set `MONGO_URL_TEST=mongodb://localhost:27017` to use an existing server instead.)

| File | What it proves |
|---|---|
| `test/authz.test.ts` | **Every relationship × every action** (admin, owner, editor with edit, editor with view, viewer with view, viewer with edit via group, editor with no access, viewer with no access) × (view, download, versions, old version, new version, list grants, create link, list links, delete). Plus share rules, lists, search and counts never leaking, **guessed, neighbouring, random and malformed ids all returning 404**, query-operator injection, and admin-only endpoints. |
| `test/features.test.ts` | Trash (tombstones, restore exactness, purge, 7-day auto purge), temporary links (anonymous view, token not stored, **expiry while viewing**, early end, suspended in trash), groups (grant via group, **removal takes effect immediately**, group delete), **role changes on the next request with the same session**, **8 simultaneous version uploads**, and file validation (type, magic bytes, 5 MB). |
| `test/policy.test.ts` | Unit tests of the pure policy. Each defense layer is tested on its own. These were added after mutation testing showed two layers masking each other (see DECISIONS.md). |

## Demo accounts

All passwords are **`Password123!`**

| User | Email | Role |
|---|---|---|
| Alice | alice@example.com | Admin |
| Bob | bob@example.com | Editor |
| Charlie | charlie@example.com | Editor |
| David | david@example.com | Viewer |

The login page has one-click buttons that fill in each account.

## What's implemented

- Login and logout with an httpOnly, SameSite=Strict session cookie. The session holds only the user id, and the role and groups are reloaded from the database on **every** request.
- Upload and download of PDF, CSV and TXT files up to 5 MB, with the type checked by extension **and** content. A searchable list (filename) with a type filter that shows only what you may see. Actions match your permissions.
- Versions: new versions keep the old ones, the history shows who uploaded each one, when, and its size, and any version can be downloaded. Concurrent uploads are safe.
- Sharing with users or groups, as Can view or Can edit, with role caps. Editors can share view only.
- Soft delete, trash, restore and purge, plus automatic purge after 7 days. Grantees see a tombstone.
- Temporary view-only links (15 min, 1 h, 24 h): a live countdown, expiry while viewing, early ending, and a list of active links.
- Admin: change roles (takes effect immediately) and manage groups and members.
- Inline preview (TXT, CSV as a table, PDF), plus loading, empty, error and validation states. Responsive down to 375 px.
- Docker Compose for the whole stack.

## Assumptions (where the brief is silent)

1. An **edit grant** lets an editor upload new versions of someone else's document. It does **not** let them delete it, share it, or create temp links. Those belong to the owner and admins.
2. An **owner whose role is lowered to viewer** keeps view and download access to their own documents but can no longer change, share, link or delete anything. The role cap always wins.
3. **Admins** may grant `edit`. Editors may grant only `view`. Nobody can grant `edit` directly to a user whose role is viewer. A **group** grant of `edit` is allowed and is capped per member by that member's role.
4. A **view** grant allows viewing and downloading every version. Download is treated as part of viewing.
5. A document you can't see returns **404**, the same as one that doesn't exist (including malformed ids), never 403. So ids can't be probed. 403 is only returned when you can see the document but not do that action.
6. **Trash:** everyone who had access sees a tombstone in their document list (name, who deleted it, when) but can't open it. The owner and admins see it under **Trash** and can open, restore or purge it. A trashed document can't be changed or shared until it's restored.
7. **Temp links** always show the document's **current** version. A link is suspended (not deleted) while its document is in the trash, so restoring brings unexpired links back, exactly as they were. Permanent delete removes the links.
8. The **7-day purge** is a periodic job (every 10 min by default), so a document disappears within about 10 minutes after the 7 days are up, not to the second.
9. Every **new version** must be the same file type as the document.
10. An admin **can't change their own role**, which prevents locking out the last admin. Roles are limited to admin, editor and viewer.
11. **Deleting a group** removes its grants from every document.
12. **Search** is a case-insensitive substring match on the filename.

## Threat-model note

| # | Misuse | Handled? |
|---|---|---|
| 1 | **Guessing or enumerating document ids** (IDOR) | ✅ Every route goes through `getAuthorizedDocument`, so an invisible document returns 404, the same as a missing one. Tested with real, neighbouring, random and malformed ids. |
| 2 | **Escalating via permissions** (a viewer given edit, an editor re-sharing as edit, a grantee re-sharing) | ✅ Role caps in `policy.ts` and `shareRuleViolation`, with each layer unit-tested. |
| 3 | **A stale session after demotion or group removal** | ✅ The token holds only the id, and the role and groups are reloaded on every request. Long uploads are re-checked after the body arrives. |
| 4 | **Malicious uploads** (wrong type, a renamed binary, path traversal in the filename, huge files) | ✅ Type checked by extension and magic bytes, text must be UTF-8 with no NUL bytes, a 5 MB limit enforced by multer, and files stored under random UUID keys. ⚠️ No antivirus scan. Files are served with `nosniff` and an exact Content-Type. |
| 5 | **A leaked temp link** | ⚠️ It works until it expires or is ended. That's why durations are short, links can be ended early, only the sha256 hash is stored, tokens are 256-bit, and we send `Referrer-Policy: no-referrer`. We **accept** that a viewer can screenshot or save what they're shown (see ARCHITECTURE §4). |
| 6 | **CSRF and XSS** | ✅ SameSite=Strict httpOnly cookie, JSON APIs, React escaping, and no `dangerouslySetInnerHTML`. ⚠️ No CSP header yet. |
| 7 | **Brute-force login** | ⚠️ An in-memory limit of 10 failures per IP+email per 15 min. It's per instance, so production would need Redis. |
| 8 | **NoSQL operator injection and regex DoS in search** | ✅ Zod validates bodies, Express 5's simple query parser never builds objects, and search input is regex-escaped. |
| 9 | **Not handled:** account lockout and MFA, audit log, rate limiting on API and download volume, per-user storage quotas, malware scanning. These are out of scope for 2.5 hours and listed in Known limitations. |

## Known limitations

- **Early link revocation** reaches someone *already viewing* within about 10 seconds (the page polls every 10 s). Any new request is refused immediately. Expiry by time is exact, because the page runs a local countdown corrected for clock skew.
- If the process crashes between writing a file and inserting its version row, there's an **unreferenced file** on disk. It's never served, but nothing cleans it up yet. The fix is a reconciliation sweep. A failed upload can leave a **gap in version numbers**.
- Adding or replacing a grant is two updates (`$pull` then `$push`), so two concurrent changes to the *same* grant could leave a duplicate. The more generous one wins, so this can't escalate access.
- No pagination (lists are capped at 500), and no frontend tests (the UI was checked manually and with headless browser screenshots).
- The PDF preview uses the browser's PDF viewer, which can save a copy, including on the share page. That's accepted (ARCHITECTURE §4).
- The login throttle and purge job are in-process (see ARCHITECTURE §9 for multi-instance fixes).
- Optional extras (audit log, CSV inspector service, S3/MinIO) were not built.
- The demo users' passwords are all the same and are documented here, by design.

## How AI was used

The whole build was done in one Claude Code session, directed by me. The full transcript is submitted alongside the repo. The main session wrote the backend and tests, and a parallel sub-agent wrote the React client from the API contract. **[docs/DECISIONS.md](docs/DECISIONS.md)** lists what I questioned, corrected or rejected, and how each piece was verified.

## Demo screenshots

Generated by `scripts/ui-demo.mjs` against the Docker stack. They're in [docs/screenshots](docs/screenshots):

| | |
|---|---|
| Version history and sharing (editor can only give view) | ![](docs/screenshots/04-detail-versions-sharing.png) |
| Temp link while viewing | ![](docs/screenshots/05-share-link-viewing.png) |
| Same page after the link expires | ![](docs/screenshots/07-share-link-expired.png) |
| Viewer opens a document not shared with them | ![](docs/screenshots/09-david-denied-not-shared.png) |
| Viewer sees a tombstone of a trashed shared document | ![](docs/screenshots/10-david-sees-tombstone.png) |
| Owner's trash | ![](docs/screenshots/11-bob-trash.png) |
| Rejected upload | ![](docs/screenshots/03-reject-exe.png) |
| Admin: roles and groups | ![](docs/screenshots/13-admin.png) |
