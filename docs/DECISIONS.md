# Decision notes

## Key technical decisions

| Decision | Why | Trade-off |
|---|---|---|
| **React + Express** (not Next.js) | A clear split between the browser and the server. All authorization lives in one Express process with one policy module, which is easy to audit and test with Supertest. | Two build pipelines. |
| **One policy module (`policy.ts`) plus one gatekeeper (`getAuthorizedDocument`)** | Routes can't turn an id into a document any other way, and list/search use `visibilityFilter` from the same module. | Every document route loads the document once, even when it only needs part of it. |
| **The session JWT holds only the user id. Role and groups are loaded from MongoDB on every request** | Role and group changes must apply on the very next action. | Two small indexed queries per request. If needed, they could be cached briefly with an explicit invalidation event. |
| **httpOnly SameSite=Strict cookie** (not a token in localStorage) | XSS can't read it, and Strict blocks cross-site requests that would use it (CSRF). | Same-origin deploy needed (nginx or Vite proxy). |
| **404 for invisible, 403 for visible but not allowed** | Hidden documents are indistinguishable from missing ones, including in counts and search. | Slightly less helpful error messages for guessers, which is intended. |
| **Grants embedded in the document; versions in their own collection** | Grants are small and always read with the document, so one atomic update works and soft delete preserves them. Versions grow without limit and are written concurrently. | Finding "everything shared with group X" uses a multikey index on `grants.subjectId`. |
| **Concurrent versions: write the file → `$inc` the counter → insert the version row → `conditional (`$lt`) move of `currentVersion`** | Each upload atomically gets a unique number, the unique index is a backstop, and the newest number always wins the pointer. | A failure after `$inc` leaves a gap in the numbers (accepted). |
| **Soft delete = `deletedAt` only** | Restore is exact for free: versions, grants and links are untouched. | Every query must filter on trash state (centralised in the list routes and `can()`). |
| **Temp link: random 256-bit token, only the sha256 stored, checked on every request; the page polls every 10 s and runs a countdown** | A leak of the database doesn't leak working links. Expiry ends access even for an open page. | Up to 10 s delay for *early* revocation to reach an open page. |
| **Type check by content** (PDF magic bytes, text must be UTF-8 with no NUL) | Clients can lie about the extension and MIME type. | A real PDF parser and an AV scan would be stronger. |
| **Ephemeral JWT secret in docker compose when none is given** | "One command from a clean checkout" with **no secret in any file**. | Sessions end when the API restarts. Production must set `JWT_SECRET`. |

## AI-generated work I corrected or rejected

I directed one Claude Code session. The main thread wrote the backend and tests, and a sub-agent wrote the client. These are the times the AI output was wrong or not good enough, and what I did about it:

1. **Login throttle locked out real users.** The first version counted *every* login attempt, including successful ones (20 per 15 min). The test suite found it straight away: logins started returning 429 halfway through the run. I changed it to count **failed** attempts only (10 per IP+email) and to reset the count on success.
2. **Tests that couldn't fail.** All 31 feature tests passed on the first run, which looked too good, so I ran **mutation tests**. I deleted the viewer role cap in `policy.ts`, and **all 115 tests still passed**. I deleted the other viewer check (`roleCanWrite` in `uploadVersion`), and they **still passed**. The two layers were masking each other, so neither was tested on its own. I added `test/policy.test.ts` (unit tests for each layer) and an integration case where an owner demoted to viewer tries to upload a version. Each mutant now fails the suite.
3. **An injection test asserted the wrong thing.** The AI's test expected `?q[$ne]=x` to return 400. Express 5's simple query parser never builds objects, so the injection is ignored and the request returns 200. The property that matters is that **visibility doesn't widen**, so I rewrote the test to assert `total === 0` for an outsider.
4. **A commit swept in unrelated work.** `git add -A` picked up the sub-agent's half-written client files into a "tests" commit. I split it with `git reset --soft` before pushing, so each commit matches its message.
5. **Version upload checked authorization only before the body arrived.** A slow 5 MB upload could finish after the uploader was demoted or removed from a group. I added a second check **after** the body is received, which reloads the role and groups from the database.
6. **nginx would crash at startup.** The sub-agent noticed that a static `proxy_pass http://server:4000` stops nginx from starting if the `server` DNS name isn't resolvable yet. It switched to a per-request resolver, and I reviewed and kept that change.
7. **Reviewed the share viewer by hand** (`client/src/pages/Share.tsx`) instead of trusting the sub-agent's summary. I confirmed that on expiry it revokes the blob URL, clears the text and unmounts the viewer, and that it also reacts to 410 from the polling. I documented the 10-second early-revocation window as a known limitation instead of claiming it's instant.
8. **An incomplete test matrix.** A requirement-by-requirement audit against the brief found that 5.6 ("every role against every action") wasn't fully met. Granting and revoking, ending a link, restoring and purging were tested, but not across every relationship. I extended the matrix to 8 relationships × 14 actions on an active document and × 7 actions on a trashed one (123 → 219 tests), then mutation-checked the new rows (letting edit-grantees share fails 11 tests).
9. **My UI test script raced the UI, and I fixed the script, not the app.** The first run of the Playwright walkthrough reported "new version upload fails". Debugging with network logs and a screenshot showed the app was fine. The script set the file before the detail page had rendered, so it hit the *list page's* upload input and created a duplicate document. A second false failure came from `getByText` matching a hidden `<option>`. I fixed both (waiting for the page to render, matching visible elements only) and got 40/40. I'm recording this because a red test is not automatically an app bug.
10. **The design document drifted from the code.** ARCHITECTURE.md was written before the code. On review it claimed a `filename` index that was never created, listed old action names, and described the version pointer as `$max` when the code uses a conditional `$lt` update. I corrected it to match the code.
11. **Rejected:** putting the role in the JWT (stale after a role change), returning 403 for other people's documents (lets people probe ids), storing raw link tokens, and trusting the browser's MIME type.

## How I verified it

- **219 automated API tests** (`cd server && npm test`): role × action matrix, guessed ids, invisibility in lists, search and counts, trash, links, groups, role changes, 8-way concurrent uploads (checks the numbers are unique, every content stored exactly once, and every referenced file on disk), and validation.
- **Mutation testing** of the policy (above). Removing either viewer guard, or letting edit-grantees share, now fails the suite.
- **40-check UI walkthrough with real clicks** (`scripts/ui-e2e.mjs`), all passing, on fresh Docker data.
- **Live purge check:** backdated a trashed document by 8 days, restarted the API, saw `Purged 1 expired trashed document(s)` in the log, and confirmed its versions were gone from MongoDB.
- **Requirement audit:** [REQUIREMENTS.md](REQUIREMENTS.md) maps every line of the brief to code and evidence.
- **Clean Docker run:** `docker compose down -v && docker compose up --build`, then smoke tests through nginx (login, upload, SPA routes).
- **Headless browser walkthrough** (`scripts/ui-demo.mjs`, Playwright) against the Docker stack, producing `docs/screenshots/`:
  - Login; Bob's uploads; a rejected `.exe`
  - Detail page with version history and sharing (an editor's attempt to give edit returns **403**)
  - A temp link being viewed, then the **"This link has expired"** page after the expiry passes (the content endpoint returns **410**)
  - David (viewer): no upload button; Bob's unshared document shows **Not found**; an API upload returns **403**
  - Trash: David's tombstone, Bob's trash, the state after restore
  - Admin page; mobile layout at 375 px
- I looked at the screenshots myself, not just the script's exit code.
