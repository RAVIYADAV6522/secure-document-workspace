export type Role = 'admin' | 'editor' | 'viewer';
export type FileType = 'pdf' | 'csv' | 'txt';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface Permissions {
  level: 'none' | 'view' | 'edit' | 'owner' | 'admin';
  canView: boolean;
  canUploadVersion: boolean;
  canShare: boolean;
  canManageLinks: boolean;
  canDelete: boolean;
  canRestore: boolean;
  canPurge: boolean;
}

export interface DocItem {
  id: string;
  filename: string;
  fileType: FileType;
  deleted: boolean;
  deletedAt: string | null;
  deletedByName: string | null;
  tombstone: boolean;
  ownerId?: string;
  ownerName?: string;
  size?: number;
  currentVersion?: number;
  createdAt?: string;
  updatedAt?: string;
  purgeAt?: string | null;
  permissions: Permissions;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler = () => {};
export function setUnauthorizedHandler(fn: UnauthorizedHandler) {
  onUnauthorized = fn;
}

export async function request<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; form?: FormData; raw?: boolean; skip401?: boolean } = {},
): Promise<T> {
  const init: RequestInit = { method: opts.method ?? 'GET', credentials: 'same-origin', headers: {} };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    let code: string | undefined;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
      code = j?.code;
    } catch {
      /* not json */
    }
    if (res.status === 401 && !opts.skip401) onUnauthorized();
    throw new ApiError(res.status, msg, code);
  }
  if (opts.raw) return res as unknown as T;
  const ct = res.headers.get('content-type') ?? '';
  if (ct.includes('application/json')) return (await res.json()) as T;
  return (await res.text()) as unknown as T;
}

export const api = {
  get: <T>(p: string) => request<T>(p),
  post: <T>(p: string, body?: unknown) => request<T>(p, { method: 'POST', body: body ?? {} }),
  put: <T>(p: string, body?: unknown) => request<T>(p, { method: 'PUT', body: body ?? {} }),
  patch: <T>(p: string, body?: unknown) => request<T>(p, { method: 'PATCH', body: body ?? {} }),
  del: <T>(p: string) => request<T>(p, { method: 'DELETE' }),
  upload: <T>(p: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<T>(p, { method: 'POST', form: fd });
  },
};

export const MAX_BYTES = 5 * 1024 * 1024;

/** Client-side check for fast feedback. The server re-validates type and content. */
export function checkFile(file: File, mustBe?: FileType): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext !== 'pdf' && ext !== 'csv' && ext !== 'txt') return 'Only PDF, CSV and TXT files are allowed.';
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_BYTES) return 'File is larger than the 5 MB limit.';
  if (mustBe && ext !== mustBe) return `A new version must be a ${mustBe.toUpperCase()} file.`;
  return null;
}

export function formatSize(n?: number) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function formatDate(s?: string | null) {
  if (!s) return '—';
  return new Date(s).toLocaleString();
}

export function formatCountdown(ms: number) {
  if (ms <= 0) return '0s';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec}s`;
  return `${sec}s`;
}

/** Minimal CSV parser (handles quotes). */
export function parseCsv(text: string, maxRows = 200): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= maxRows) return rows;
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
