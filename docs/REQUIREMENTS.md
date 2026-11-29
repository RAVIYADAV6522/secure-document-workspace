# Requirements traceability

Every requirement in the brief, where it's implemented, and the evidence that it works.

**Evidence key:**
- **API** = `server/test/*.test.ts` (219 tests, `cd server && npm test`)
- **UI** = `scripts/ui-e2e.mjs` (40 checks with real clicks in a headless browser against the Docker stack)
- **Shot** = `docs/screenshots/`
- **Live** = checked by hand against the running Docker stack

Status: ✅ done · ⚠️ done with a documented limitation · ❌ not done

## 2. Technology

| Requirement | Status | Where / evidence |
|---|---|---|
| TypeScript | ✅ | `server/` and `client/` are TypeScript, and both type-check cleanly (`tsc`) |
| MongoDB | ✅ | Mongoose models in `server/src/models.ts` |
| Server-side APIs, React + Express | ✅ | `server/src/app.ts` and `routes/`; `client/` |
| **All access decisions on the server** | ✅ | `server/src/policy.ts` + `getAuthorizedDocument` (`documentService.ts`). The UI only *hides* buttons, based on `permissions` the server computes. **API:** the whole matrix calls the API directly, with no UI involved. |
| Files on the local server | ✅ | `storage.ts`, `uploads/<uuid>` (a Docker volume in compose) |
| No registration, password reset or SSO | ✅ | Login only, with seeded users |

## 3. Users and roles

| Requirement | Status | Where / evidence |
|---|---|---|
| Simple login, four seeded accounts, credentials in README | ✅ | `seed.ts` (idempotent, runs on start). README → Demo accounts. **UI:** every UI check logs in through the form. |
| Admin: manages everything | ✅ | `effectiveLevel` returns `admin` for every document. **API** matrix rows `admin` |
| Editors upload and manage their own documents | ✅ | `canCreateDocument`, owner level. **API** rows `owner` |
| Viewers can never create, change or remove anything, whatever is shared | ✅ | The role cap in `grantedLevel` **and** `roleCanWrite` in `can()`, two independent layers, each unit-tested. **API** rows `viewerWithView` and `viewerWithEditViaGroup`; "admins and editors can upload; viewers cannot". **UI:** "viewer has no upload / delete / link controls". |
| A document permission never exceeds what the role allows | ✅ | The role cap. **API:** `policy.test.ts` "caps an edit grant at view"; "an edit grant is capped immediately when the grantee becomes a viewer". |

## 4.1 Documents

| Requirement | Status | Where / evidence |
|---|---|---|
| Upload and download PDF, CSV and TXT up to 5 MB | ✅ | `POST /api/documents`, `GET …/download`. **API** "accepts pdf/csv/txt…", "rejects files over 5 MB". **UI** upload. |
| Reject anything else with a clear message | ✅ | `validateUpload` checks the extension **and** the content. **API:** `.exe` returns 415, a fake `.pdf` returns 415, a binary `.txt` returns 415. **UI** + **Shot** `03-reject-exe` |
| Keep filename, owner, type, size, created and updated dates | ✅ | `documents` collection. **API** "stores metadata…" |
| A searchable list (by filename) of what the user may see, filterable by type, with actions matching their role | ✅ | `GET /api/documents?q=&type=`, with per-row `permissions`. **API** "never appear in lists, search or counts". **UI** search, filter, and role-based buttons |
| Authorized users can delete | ✅ | Soft delete (5.1). **API** matrix `softDelete` |

## 4.2 Sharing

| Requirement | Status | Where / evidence |
|---|---|---|
| Owners and admins grant and revoke access for specific users | ✅ | `PUT/DELETE /api/documents/:id/grants`. **API** matrix `addGrant` and `removeGrant` (grantees 403, outsiders 404). "revoking a grant removes access immediately". **UI** share with David |
| Two levels: Can view, Can edit. Viewers can never get edit | ✅ | `shareRuleViolation`. **API** "nobody can give a viewer edit access directly", plus the group-edit cap |
| Editors share view only | ✅ | **API** "editors can share only view access". **UI:** "Can edit" isn't offered to editors. **Live:** an editor trying edit gets 403 |
| An unauthorized document is invisible in lists, search, counts and direct requests | ✅ | `visibilityFilter` + 404 from `getAuthorizedDocument`. **API** invisibility tests, plus **guessed, neighbouring, random and malformed ids returning 404 on every endpoint**. **UI** "direct URL now shows Not found" |

## 4.3 Versions

| Requirement | Status | Where / evidence |
|---|---|---|
| Upload a new version without losing earlier ones | ✅ | `POST …/versions` → `addVersion`. **API** "keeps earlier versions…". **UI** v2 in history |
| History shows uploader, date and size; earlier versions downloadable | ✅ | `GET …/versions`, `GET …/versions/:n/download`. **API** checks `[2,'Charlie',3],[1,'Bob',11]` and downloads v1. **Shot** `04` |
| The same rules apply to every version | ✅ | Every version route uses the same `getAuthorizedDocument(…,'view')`. **API** matrix `downloadOldVersion` for every relationship |

## 4.4 Interface

| Requirement | Status | Where / evidence |
|---|---|---|
| Clean, responsive workspace: login, list, upload, download, sharing | ✅ | `client/src/pages/*`. **Shot** `14-mobile`, `15-mobile-detail` (375 px) |
| Loading, empty, validation and error states | ✅ | **UI** empty search state, rejection message, "Not found" page. **Shot** `03`, `09` |
| Everything persists across a page refresh | ✅ | httpOnly cookie + `GET /api/auth/me`, with all data in MongoDB. **UI** "session and data persist across a page refresh" |

## 5.1 Soft delete and restore

| Requirement | Status | Where / evidence |
|---|---|---|
| Deleting moves a document to the trash | ✅ | Sets `deletedAt` and `deletedBy`. **UI** delete, then Trash |
| People with view or edit access see the name, who deleted it, and when | ✅ | Tombstone DTO in `toDtos`. **API** "grantees see only a tombstone". **UI** "Deleted by Bob". **Shot** `10` |
| Owner and admins see the content, restore, or remove permanently | ✅ | `can()` view/restore/purge for trashed documents. **API** trashed-document matrix (8 relationships × 7 actions). **UI** restore and Delete forever |
| Automatically removed after 7 days | ✅ | `purgeExpiredTrash` runs at startup and every 10 min. **API** "trash older than 7 days is purged automatically, newer trash is kept". **Live:** backdated a document 8 days, restarted the API, log said `Purged 1 expired trashed document(s)`, and the versions were gone |
| Restore brings back versions and sharing exactly as they were | ✅ | Restore only clears `deletedAt`. **API** "restore brings back versions, sharing and links exactly" (deep-equal on grants). **UI:** David regains access and both versions are present |

## 5.2 Temporary view-only links

| Requirement | Status | Where / evidence |
|---|---|---|
| Owner or admin creates a link for a person without an account | ✅ | `POST …/links`. **API** matrix `createLink` (only owner and admin; grantees 403). **UI** create link, anonymous view |
| The creator chooses the duration | ✅ | 15 min, 1 h or 24 h in the UI. The API accepts 1 minute to 7 days. |
| The viewer can see the document and nothing else | ✅ | Token-scoped `/api/public/*`. The token isn't a session. **API** "anonymous person can view… nothing else" (cookie, bearer and other endpoints all 401), "a link to one document cannot be used to reach another". **UI:** no download or edit controls |
| Access ends at expiry, including for someone already viewing, with a clear "link expired" message | ✅ | Checked on every request plus a client countdown and a 10 s poll. **API** "expires… even for someone already viewing" (410). **Shot** `05` → `07`. **UI** end early → "expired" and the content is discarded |
| The creator ends a link early and sees the active links | ⚠️ | `GET/DELETE …/links`. **API** + **UI**. ⚠️ An already-open page notices an *early* end within ≤10 s (new requests are refused instantly). |
| Decide and state how strict "view only" is | ✅ | ARCHITECTURE §4: no download button, `inline` + `no-store`, no context menu. We **accept** that screenshots or a browser save can't be prevented. |

## 5.3 Role changes take effect immediately

| Requirement | Status | Where / evidence |
|---|---|---|
| Abilities change on the very next action, even when signed in | ✅ | The JWT holds only the user id. `authenticate` reloads the role and groups every request, and version uploads re-check after the body arrives. **API** demote, promote and grant-cap tests (same cookie). **UI:** Charlie demoted in the admin UI → the next upload is 403 and the upload button disappears |
| A simple way for admins to change roles | ✅ | Admin page role dropdown. **UI** + **Shot** `13` |

## 5.4 Groups

| Requirement | Status | Where / evidence |
|---|---|---|
| Admins create groups; documents can be shared with groups | ✅ | `/api/admin/groups*`, `subjectType: 'group'`. **API** + **UI** |
| Access combines direct and group grants, the more generous wins, within role limits | ✅ | `grantedLevel`. **API** "the more generous grant wins", "viewerWithEditViaGroup" capped |
| Removing someone from a group removes that access immediately | ✅ | Groups are reloaded each request. **API** "removing someone from a group removes that access straight away", "keeps access granted directly". **UI** "removed from group → access gone immediately" |

## 5.5 Simultaneous uploads

| Requirement | Status | Where / evidence |
|---|---|---|
| Overlapping new-version uploads are both handled, history stays consistent, no file is lost or unreferenced | ✅ | Atomic `$inc` counter + unique index + conditional pointer move. The file is deleted if the database step fails. **API:** 8 parallel uploads → numbers 2..9 with no duplicates, every content stored exactly once, every file on disk, `currentVersion` = 9 |

## 5.6 Automated authorization tests

| Requirement | Status | Where / evidence |
|---|---|---|
| A single command | ✅ | `cd server && npm test` (in-memory MongoDB, no setup) |
| Every role against every action, including guessed ids | ✅ | `authz.test.ts`: **8 relationships × 14 actions on an active document + 8 × 7 on a trashed one**, guessed/neighbouring/random/malformed ids on every endpoint, admin endpoints, creation by role |
| Tests for trash, temp links, group removal, role changes | ✅ | `features.test.ts` sections of the same names |
| Tests actually catch regressions | ✅ | Mutation-tested: removing either viewer guard, or letting edit-grantees share, fails 1–11 tests (see DECISIONS.md) |

## 6–10. Written deliverables and submission

| Requirement | Status | Where |
|---|---|---|
| ARCHITECTURE (10 questions, at least one diagram, written while building) | ✅ | `ARCHITECTURE.md` (mermaid + ASCII). The first commit is the design. |
| Threat-model note (5–10 lines) | ✅ | README → Threat-model note |
| Setup, seed steps, demo credentials, env template with no secrets | ✅ | README; `server/.env.example`, `.env.example` |
| Docker: one command, the whole app including the DB and seeded users | ✅ | `docker compose up --build`. Verified from a **fresh clone**. |
| Decision notes | ✅ | `docs/DECISIONS.md` |
| Demo | ✅ | `docs/screenshots/` (main flows, link expiring, trash and restore, access refused) |
| Known limitations | ✅ | README → Known limitations |
| Complete AI history | ✅ | This Claude Code conversation, exported or shared and submitted with the repo |

## 8. Optional extras

| Extra | Status |
|---|---|
| Audit log with an admin view | ❌ not built (next on the list) |
| CSV inspector service | ❌ not built |
| S3-compatible local storage | ❌ not built (storage is isolated in `storage.ts`, so it's a contained change) |
| Docker | ✅ (bonus) |
