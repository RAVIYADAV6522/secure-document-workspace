# Architecture — Secure Document Workspace

> The first version was written before any code (see the first commit, `91d13a4`). It was updated as the build went on, and the git history shows each change.

## 1. Main parts and request flow

```mermaid
flowchart LR
  B[Browser<br/>React SPA] -- "HTTPS /api/* (httpOnly session cookie)" --> N[nginx<br/>static SPA + reverse proxy]
  N -- "/api/*" --> A[Express API<br/>TypeScript]
  A -- "authenticate():<br/>load user + groups from DB" --> M[(MongoDB)]
  A -- "authorize(action, doc)<br/>central policy" --> P[policy.ts]
  A -- "read/write bytes" --> F[(Local file store<br/>uploads/&lt;uuid&gt;)]
  J[Trash purge job<br/>setInterval in API] --> M
  J --> F
  X[Anonymous recipient] -- "/share/:token" --> N
```

ASCII fallback:

```
Browser ──/api──▶ nginx ──▶ Express ──▶ authenticate (JWT → load User + Groups from Mongo)
                                   └──▶ loadDocument + authorize(action)  (policy.ts, single place)
                                   └──▶ Mongo (metadata)  +  uploads/<uuid> (bytes)
```

Request flow for a download (`GET /api/documents/:id/versions/:n/download`):

1. Browser sends the request with the `sid` httpOnly cookie (a signed JWT that holds **only the user id**).
2. `authenticate` middleware verifies the signature, then **loads the user and their group ids
   from MongoDB on every request**. Role and group membership are therefore never cached in the token.
3. The route calls `getAuthorizedDocument(req, id, action)`. It loads the document and computes the
   caller's effective access (see §3). If the caller cannot see the document it returns **404**, the same
   response as a document that does not exist. If they can see it but not perform the action, it returns **403**.
4. The version row gives the storage key; the file is streamed from `uploads/<storageKey>` with
   `Content-Disposition`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`.

## 2. Data model

All metadata lives in MongoDB; file bytes live on local disk under an opaque random key (never the
user's filename, which removes path-traversal problems).

| Collection | Fields | Notes |
|---|---|---|
| `users` | name, email (unique), passwordHash (bcrypt), role `admin\|editor\|viewer` | role is read on every request |
| `groups` | name (unique), memberIds[] | index on `memberIds` |
| `documents` | filename, fileType `pdf\|csv\|txt`, ownerId, size, currentVersion, versionCounter, grants[{subjectType `user\|group`, subjectId, level `view\|edit`}], deletedAt, deletedBy, createdAt, updatedAt | grants are embedded |
| `versions` | documentId, number, storageKey, size, mimeType, uploadedBy, createdAt | **unique index (documentId, number)** |
| `sharelinks` | documentId, tokenHash (sha256, unique), expiresAt, revokedAt, createdBy, createdAt | raw token is never stored |

**Why grants are embedded in the document:** they are always read together with the document,
a document has a small number of grants, and one atomic update changes them. Soft delete only sets
`deletedAt`, so grants and versions survive untouched and restore is exact.

**Versions are a separate collection** because their number is unbounded and they are written
concurrently (see §7 and the concurrency section).

**Finding the documents a person may see** is one indexed query:

```js
{ $or: [ { ownerId: me }, { 'grants.subjectId': { $in: [me, ...myGroupIds] } } ] }
```

with compound indexes `{ownerId, deletedAt}` and `{grants.subjectId, deletedAt}` (multikey), plus `{deletedAt}` for the purge job. Search and the type
filter are ANDed onto the same query, and the count comes from the same query. So a hidden document can
never show up in a list, a search, or a count. Admins skip the `$or`. With a lot of documents this stays
an index scan over the caller's own and shared documents. Search is a case-insensitive escaped regex on
filename. At scale I would switch it to a text or Atlas Search index.

## 3. Authorization: deciding every request

The whole policy is in **`server/src/policy.ts`**, which holds pure functions with no I/O:

- `effectiveLevel(user, groupIds, doc)` returns `owner | admin | edit | view | none`.
  It takes the most generous of the direct grant and every group grant, then **caps it by role**:
  a `viewer` is capped at `view`, whatever the grant says.
- `can(user, groupIds, doc, action)` returns a boolean for one of these actions:
  `seeTombstone, view (metadata, content, versions, download), uploadVersion, share, manageLinks, delete, restore, purge`.

Role matrix (after role capping):

| Action | Admin | Owner (editor) | Edit grant (editor) | View grant (any role) | Viewer role |
|---|---|---|---|---|---|
| create document | ✅ | ✅ | — | — | ❌ |
| view / download / versions | ✅ | ✅ | ✅ | ✅ | via grant only |
| upload new version | ✅ | ✅ | ✅ | ❌ | ❌ |
| share (grant/revoke) | ✅ (view or edit) | ✅ (**view only**) | ❌ | ❌ | ❌ |
| temp links | ✅ | ✅ | ❌ | ❌ | ❌ |
| soft delete | ✅ | ✅ | ❌ | ❌ | ❌ |
| see trashed tombstone (name, by, when) | ✅ | ✅ | ✅ | ✅ | ✅ (if granted) |
| open trashed content / restore / purge | ✅ | ✅ | ❌ | ❌ | ❌ |
| change roles, manage groups | ✅ | ❌ | ❌ | ❌ | ❌ |

**How no route can forget it:**
1. Every `/api` router is mounted behind `authenticate`. Only `/api/auth/login` and `/api/public/*` are
   outside it, and `/api/public/*` only accepts share-link tokens.
2. Routes never query `Document` by id themselves. They go through `getAuthorizedDocument(req, id, action)`,
   which is the only function that turns an id into a document. It throws 404 or 403.
3. List and search use `visibilityFilter(user, groupIds)` from the same module.
4. The automated test suite (§5.6) tries every role against every action, plus guessed ids.

## 4. Temporary view-only links

- **Creation:** the owner or an admin chooses a duration (15 min, 1 h, or 24 h; capped at 7 days). The server makes 32
  random bytes, returns the token **once**, and stores only `sha256(token)` and `expiresAt`.
- **Use:** `/share/:token` is a public page. It calls `GET /api/public/links/:token`, which returns the filename,
  type and expiry, and `GET /api/public/links/:token/content`, which streams the **current version** inline.
  The server checks on **every** request that the link exists, is not revoked, has not expired, and that the document is not in the trash.
  The token gives access to nothing else, because it is not a session.
- **Expiry while viewing:** the page runs a countdown to `expiresAt` and also polls the link status every 10 s
  (that catches early revocation). When either fires, the page throws away the content it loaded (it revokes the blob URL and clears
  the text) and shows "This link has expired".
- **Early ending:** `DELETE /api/documents/:id/links/:linkId` sets `revokedAt`. The owner sees the active links with their expiry.
- **How strict "view only" is:** the viewer renders content in the page with **no download button**. Text and CSV are rendered as text,
  and PDF goes in an embedded viewer. Responses are `Content-Disposition: inline` and `Cache-Control: no-store`. **Accepted risk:** anything
  shown in a browser can be screenshotted or saved by a determined person (PDF viewer save, devtools). We
  don't pretend to prevent that. "View only" means the server grants no edit, share, or browse ability, and access
  ends at expiry.
- **What could go wrong:** a leaked URL works until it expires, which is why durations are short and links can be revoked.
  Tokens could end up in logs or Referer headers, so we send `Referrer-Policy: no-referrer`. Brute force is not realistic against 256-bit tokens.

## 5. Life of a deleted document

1. **Soft delete** (owner or admin) sets `deletedAt` and `deletedBy`. Versions, files, grants and links are **untouched**.
2. **While in trash:** grantees still see a tombstone row (name, deleted by, deleted at) but cannot open or download it.
   The owner and admins see it in Trash and can open content, restore, or purge. Temp links return "unavailable" while the document is trashed.
3. **Restore** clears `deletedAt`, so versions, grants and links come back exactly as they were. A link that expired meanwhile stays expired.
4. **Permanent delete** (manual purge, or the automatic job for documents trashed more than 7 days ago) removes the link rows, the version rows
   and the document row, then deletes the files. A periodic job (every 10 minutes by default) does the 7-day purge.

## 6. Role and group changes for signed-in users

The session JWT carries only the user id. `authenticate` reads the user's **current role** and **current
group memberships** from MongoDB on every request, so a demotion, a promotion or a removal from a group applies
on the very next API call. The UI also refetches `/api/auth/me` and the document list on navigation, so menus update too.
If a user is deleted, their next request gets 401.

## 7. Failure halfway through

- **Upload / new version:** (1) the bytes are written to `uploads/<uuid>`, (2) `versionCounter` on the document is incremented atomically, (3) the version row is inserted,
  (4) the document's `currentVersion` is moved forward with a conditional update (`{currentVersion: {$lt: n}} → $set n`), so it only ever moves forward. If step 2 or 3 fails, the file is deleted in a `catch`. If the process
  crashes between steps, the file is orphaned but **never referenced**. A reconciliation sweep (deleting files with no version row) is
  documented as next work. A gap in the version numbers is possible after a failure and is accepted.
- **Concurrent new versions:** step 2's `$inc` is atomic, so two uploads get different numbers (n+1 and n+2) and both are stored.
  The conditional update makes sure `currentVersion` ends up at the highest number whichever request finishes last. The unique index on (documentId, number) is a backstop.
- **Permanent delete:** the database rows are removed first, then the files. A crash after the database step leaves orphan files (harmless
  and unreferenced), never a database row pointing at a missing file.

## 8. Running on AWS

- **Files:** a private S3 bucket (Block Public Access, SSE-KMS). Downloads are short-lived (60 s) **pre-signed URLs** issued only
  after `authorize()` passes, or they are streamed through the API.
- **Data:** MongoDB Atlas (in-region, VPC peering or PrivateLink) or Amazon DocumentDB. Backups and PITR are on.
- **Compute:** the API container on ECS Fargate behind an ALB with TLS through ACM. The SPA goes on S3 + CloudFront.
- **Secrets:** the JWT secret and DB credentials are in AWS Secrets Manager and injected as task env vars. Nothing is in the images.
- **Purge job:** an EventBridge Scheduler task or a Lambda instead of in-process `setInterval`.
- **Deploy:** GitHub Actions builds the images, pushes them to ECR, and runs an ECS rolling or blue/green deploy. CloudWatch handles logs and alarms.

## 9. Several copies behind a load balancer

| Breaks | Fix |
|---|---|
| Files on local disk exist on only one instance | S3 (or the S3-compatible MinIO locally) |
| The purge job runs on every copy | It's idempotent already. Even so, run it as one scheduled task, or take a Mongo lease lock |
| An in-memory login rate limiter is per instance | A Redis-backed rate limiter |
| JWT secret | It's the same secret from Secrets Manager on every instance. Sessions are stateless, so there's no sticky-session need |

Role, group and link checks already read from the shared database, so they stay correct.

## 10. What I left out deliberately, and what's next

**Left out deliberately** (in the 2.5 h timebox, correctness of the required features came first):
- The optional extras: audit log, CSV inspector service, S3/MinIO storage.
- Pagination (lists are capped at 500). The visibility query is indexed, so adding a cursor is a small change.
- Malware scanning, a CSP header, MFA and account lockout, per-user quotas.
- An orphan-file reconciliation sweep (orphans are possible only after a crash mid-upload, and they're never served).
- Instant push of early link revocation to open viewers. Polling every 10 s was chosen over WebSockets for simplicity.

**What I'd build next, in order:**
1. **Audit log** (upload, download, share, link create/use, delete, role and group changes) with an admin view. It's the most valuable for a security product.
2. **S3 storage** behind the same `storage.ts` interface, plus pre-signed downloads (needed for §8 and §9 anyway).
3. A reconciliation job for orphan files, and a lease lock so only one instance purges.
4. Pagination plus a text index for search.
5. A CSP header, Redis-backed rate limits, and MFA for admins.
