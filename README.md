# Secure Document Workspace

Datastride full-stack assessment. **Stack:** React (Vite) + Express + TypeScript + MongoDB (Mongoose). Files are stored on local disk.

> Work in progress. This README is updated as features land. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Assumptions (where the brief is silent)

1. **Edit grant** lets an editor upload new versions of someone else's document. It does **not** let them delete it, share it, or create temp links. Those belong to the owner and admins.
2. An **owner whose role is lowered to viewer** keeps view and download access to their own documents but can no longer change, share or delete anything. The role cap always applies.
3. **Admins** may grant `edit`. Editors may grant only `view`. Nobody can grant `edit` to a user whose role is viewer. A group grant of `edit` is capped per member by that member's role.
4. A **view** grant allows view and download of every version. Download is treated as part of viewing.
5. Documents a user can't see return **404** (as if they don't exist), never 403, so ids can't be probed.
6. **Trash tombstones** are shown to everyone who had access (name, deleted by, deleted at), but only the owner and admins can open, restore or purge.
7. **Temp links** always show the document's **current** version. A link stops working while its document is in the trash and starts working again on restore if it hasn't expired. A link is suspended, not deleted, when its document is trashed.
8. **The 7-day purge** runs as a periodic job (every 10 min by default), not exactly to the second.
9. File type is checked by **extension and content**: PDFs must start with `%PDF-`, and CSV and TXT must be valid UTF-8 text with no NUL bytes. The browser's MIME type is not trusted.
10. Every new version must keep the same file type as the document.
