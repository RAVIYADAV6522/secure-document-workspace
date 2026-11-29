# Secure Document Workspace

Datastride full-stack assessment. People upload, version and share PDF, CSV and TXT documents. What each person can do depends on their **role** and the **permissions on each document**. Every access decision is made on the server.

**Stack:** React 19 + Vite (TypeScript) · Express 5 (TypeScript) · MongoDB 7 (Mongoose) · files on local disk · Vitest + Supertest + mongodb-memory-server.

- Design: **[ARCHITECTURE.md](ARCHITECTURE.md)** (the 10 questions plus diagrams)
- Decisions, AI usage and verification: **[docs/DECISIONS.md](docs/DECISIONS.md)**
- Every requirement → code → evidence: **[docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)**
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

This runs **219 tests** against an in-memory MongoDB, so it needs no setup. (The first run downloads a MongoDB binary. Set `MONGO_URL_TEST=mongodb://localhost:27017` to use an existing server instead.)

| File | What it proves |
|---|---|
| `test/authz.test.ts` | **Every relationship × every action**: 8 relationships (admin, owner, editor with edit, editor with view, viewer with view, viewer with edit via group, editor with no access, viewer with no access) × 14 actions on an active document (view, download, versions, old version, new version, list/add/remove grants, create/list/revoke links, restore, purge, delete) **plus** × 7 actions on a **trashed** document. Plus share rules, lists, search and counts never leaking, **guessed, neighbouring, random and malformed ids all returning 404**, query-operator injection, and admin-only endpoints. |
| `test/features.test.ts` | Trash (tombstones, restore exactness, purge, 7-day auto purge), temporary links (anonymous view, token not stored, **expiry while viewing**, early end, suspended in trash), groups (grant via group, **removal takes effect immediately**, group delete), **role changes on the next request with the same session**, **8 simultaneous version uploads**, and file validation (type, magic bytes, 5 MB). |
| `scripts/ui-e2e.mjs` | **40 UI checks with real clicks** (Playwright) against the Docker stack: upload, rejection, refresh persistence, search and filter, new version, sharing, temp link (view → ended → content gone), role change while signed in, groups (add → access, remove → gone), trash → tombstone → restore → purge. |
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

## Assumptions (where the brief is silent), and why

The brief says: "Where this brief is silent, make a reasonable decision and record it." Each assumption below says **what** we decided and **why**. The guiding rule is that when it's unclear, **the safer option wins**, because authorization correctness is 30% of the grade and the brief puts "correct and safe" first.

| # | Assumption | Why |
|---|---|---|
| 1 | An **edit grant** lets an editor upload **new versions** of someone else's document. It does **not** let them delete it, share it, or create temp links. | The brief says owners and admins share and that editors manage *their own* documents. "Edit" most naturally means changing the content, and a version keeps history so nothing is lost. Deleting, re-sharing and anonymous links are destructive or widen access, so they stay with the owner and admins. |
| 2 | An **owner demoted to viewer** keeps view and download access to their own documents, but loses every write action (new version, share, links, delete, restore). | "Viewers can never create, change or remove anything" is absolute, so writes must stop. Making their own files invisible to them would be surprising and isn't required, so they keep read access. |
| 3 | **Admins** may grant `edit`. **Editors** may grant only `view`. **Nobody** can grant `edit` directly to a user whose role is viewer, and the API says why. A **group** grant of `edit` is allowed and is capped per member by their role. | The brief says editors give view only and viewers can never get edit. Refusing a direct edit grant to a viewer gives clear feedback instead of a grant that does nothing. A group mixes roles, so the cap is applied per member at check time, which also covers someone being demoted later. |
| 4 | A **view** grant allows viewing **and downloading** every version. | The brief lists "upload and download" as core actions and says "the same access rules apply to every version". Viewing in a browser already gives the bytes, so blocking download would be pretend security for signed-in users. Strict view-only applies to anonymous temp links (5.2). |
| 5 | Documents you can't see return **404** (also for malformed ids), never 403. **403** is only for a document you *can* see but an action you can't do. | "Invisible in every way… direct requests": a 403 would confirm the id exists. |
| 6 | **Trash:** every grantee (direct or via a group) sees a **tombstone** in their normal document list (name, who deleted it, when) but can't open it. The owner and admins see it under **Trash**. A trashed document can't get new versions, sharing changes or new links until it's restored. | That's the wording of 5.1. Freezing a trashed document keeps "restore exactly as it was" true. |
| 7 | **Restore** brings back versions, grants **and still-valid temp links**. Links are **suspended** while their document is in the trash, and a link that expired meanwhile stays expired. | "Restoring brings back… sharing exactly as it was". A temp link is a form of sharing. Suspending (not deleting) is the only way to restore exactly. |
| 8 | A temp link always shows the document's **current version**. | The recipient expects "the document". Pinning a version would show stale content after an update. |
| 9 | Temp link durations: **15 min, 1 h, 24 h** in the UI. The API accepts 1 min to 7 days. | These are the examples in the brief. The 7-day cap limits how long a leaked link can be used. |
| 10 | **How strict "view only" is:** no download button, `Content-Disposition: inline`, `no-store`, no context menu, and the content is thrown away on expiry. We **don't** claim to stop screenshots or a browser "save as". | The brief asks us to decide and explain. Anything shown in a browser can be copied, so honest limits beat false guarantees (ARCHITECTURE §4). |
| 11 | The **7-day purge** runs at startup and every **10 minutes**, so deletion is within about 10 min of the 7 days, not to the second. | A periodic job is simple, idempotent and testable. Precision to the second isn't required. |
| 12 | Every **new version must be the same type** as the document (a TXT stays a TXT). | The document's type is metadata used for filtering and preview. Changing it between versions would make the type filter lie. |
| 13 | File type is checked by **extension and content** (PDF magic bytes, text must be UTF-8 with no NUL bytes). The browser's MIME type is ignored. | "Anything else must be rejected": a renamed `.exe` must not pass. |
| 14 | An admin **can't change their own role**. | Prevents locking out the last admin. |
| 15 | **Deleting a group** removes its grants from every document. | Otherwise orphaned grants would be confusing. Removal must never leave hidden access behind. |
| 16 | **Search** is a case-insensitive *substring* match on the filename, and the input is treated literally (regex escaped). | That's how people search for "report". Escaping prevents regex injection and ReDoS. |
| 17 | Sessions last **8 hours**. Failed logins are limited to **10 per IP+email per 15 min**. | A working day's session. Basic protection against brute-forcing passwords. |
| 18 | The `/api/directory` share picker (names and roles) is available to **editors and admins** only. | They need it to share. Viewers can't share, so they don't get the user list. |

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
- No pagination (lists are capped at 500). No frontend unit tests. The UI is covered by the 40-check Playwright walkthrough (`scripts/ui-e2e.mjs`) instead.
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
