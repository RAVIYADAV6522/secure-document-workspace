import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, checkFile, formatCountdown, formatDate, formatSize, type DocItem, type Role } from '../api';
import { useSession, useToast } from '../session';
import { Preview } from './Preview';

interface VersionRow {
  number: number;
  size: number;
  createdAt: string;
  uploadedByName: string;
  current: boolean;
}

export function DocumentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const navigate = useNavigate();
  const [doc, setDoc] = useState<DocItem | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [versions, setVersions] = useState<VersionRow[] | null>(null);
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);

  useEffect(() => {
    let cancel = false;
    setError(null);
    api
      .get<DocItem>(`/api/documents/${id}`)
      .then(async (d) => {
        if (cancel) return;
        setDoc(d);
        if (d.tombstone) return;
        const v = await api.get<{ items: VersionRow[] }>(`/api/documents/${id}/versions`);
        if (!cancel) setVersions(v.items);
      })
      .catch((e) => {
        if (cancel) return;
        const status = e instanceof ApiError ? e.status : 0;
        setError({
          status,
          message: status === 404 ? "Document not found, or you don't have access to it." : e.message,
        });
      });
    return () => {
      cancel = true;
    };
  }, [id, tick]);

  if (error)
    return (
      <section>
        <Link to="/documents">← Back to documents</Link>
        <div className="empty">
          <h3>{error.status === 404 ? 'Not found' : 'Something went wrong'}</h3>
          <p>{error.message}</p>
        </div>
      </section>
    );
  if (!doc) return <div className="muted pad">Loading…</div>;

  if (doc.tombstone)
    return (
      <section>
        <Link to="/documents">← Back to documents</Link>
        <div className="empty">
          <h3>{doc.filename}</h3>
          <p>
            This document is in the trash. It was deleted by {doc.deletedByName ?? 'someone'} on {formatDate(doc.deletedAt)}.
          </p>
        </div>
      </section>
    );

  const p = doc.permissions;

  const act = async (fn: () => Promise<unknown>, msg: string, after?: () => void) => {
    try {
      await fn();
      toast.success(msg);
      if (after) after();
      else reload();
    } catch (e) {
      toast.error(e);
      reload();
    }
  };

  return (
    <section>
      <Link to={doc.deleted ? '/trash' : '/documents'}>← Back</Link>
      <div className="page-head">
        <h2 className="break">{doc.filename}</h2>
        <div className="actions">
          {p.canView && !doc.deleted && (
            <a className="btn" href={`/api/documents/${doc.id}/download`}>
              Download
            </a>
          )}
          {p.canDelete && (
            <button
              className="btn danger"
              onClick={() => confirm('Move this document to the trash?') && act(() => api.del(`/api/documents/${doc.id}`), 'Moved to trash', () => navigate('/documents'))}
            >
              Delete
            </button>
          )}
          {p.canRestore && (
            <button className="btn primary" onClick={() => act(() => api.post(`/api/documents/${doc.id}/restore`), 'Restored')}>
              Restore
            </button>
          )}
          {p.canPurge && (
            <button
              className="btn danger"
              onClick={() =>
                confirm('Permanently delete this document and all its versions? This cannot be undone.') &&
                act(() => api.del(`/api/documents/${doc.id}/permanent`), 'Permanently deleted', () => navigate('/trash'))
              }
            >
              Delete forever
            </button>
          )}
        </div>
      </div>

      {doc.deleted && (
        <div className="alert warn">
          In trash: deleted by {doc.deletedByName} on {formatDate(doc.deletedAt)}. It will be permanently deleted on {formatDate(doc.purgeAt)}.
        </div>
      )}

      <div className="meta card">
        <div>
          <span className="muted">Type</span> <span className="badge">{doc.fileType}</span>
        </div>
        <div>
          <span className="muted">Owner</span> {doc.ownerName}
        </div>
        <div>
          <span className="muted">Size</span> {formatSize(doc.size)}
        </div>
        <div>
          <span className="muted">Version</span> v{doc.currentVersion}
        </div>
        <div>
          <span className="muted">Created</span> {formatDate(doc.createdAt)}
        </div>
        <div>
          <span className="muted">Updated</span> {formatDate(doc.updatedAt)}
        </div>
        <div>
          <span className="muted">Your access</span> <span className="badge">{p.level}</span>
        </div>
      </div>

      <div className="grid">
        <div className="card">
          <h3>Preview</h3>
          <Preview key={`${doc.id}-${doc.currentVersion}`} url={`/api/documents/${doc.id}/download?inline=1`} fileType={doc.fileType} />
        </div>

        <div className="stack">
          <div className="card">
            <h3>Version history</h3>
            {p.canUploadVersion && <NewVersion doc={doc} onDone={reload} />}
            {!versions && <div className="muted">Loading…</div>}
            {versions && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Uploaded by</th>
                      <th>When</th>
                      <th>Size</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {versions.map((v) => (
                      <tr key={v.number}>
                        <td>
                          v{v.number} {v.current && <span className="badge">current</span>}
                        </td>
                        <td>{v.uploadedByName}</td>
                        <td>{formatDate(v.createdAt)}</td>
                        <td>{formatSize(v.size)}</td>
                        <td>
                          <a className="btn small ghost" href={`/api/documents/${doc.id}/versions/${v.number}/download`}>
                            Download
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {p.canShare && <SharingPanel docId={doc.id} />}
          {p.canManageLinks && <LinksPanel docId={doc.id} />}
        </div>
      </div>
    </section>
  );
}

function NewVersion({ doc, onDone }: { doc: DocItem; onDone: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const onFile = async (f?: File) => {
    if (!f) return;
    setErr(null);
    const problem = checkFile(f, doc.fileType);
    if (problem) {
      setErr(problem);
      return;
    }
    setBusy(true);
    try {
      const r = await api.upload<{ number: number }>(`/api/documents/${doc.id}/versions`, f);
      toast.success(`Uploaded version ${r.number}`);
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  };
  return (
    <div className="row">
      <input ref={ref} type="file" hidden accept={`.${doc.fileType}`} onChange={(e) => onFile(e.target.files?.[0])} />
      <button className="btn small primary" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? 'Uploading…' : '⬆ Upload new version'}
      </button>
      {err && <div className="alert error">{err}</div>}
    </div>
  );
}

interface Grant {
  subjectType: 'user' | 'group';
  subjectId: string;
  level: 'view' | 'edit';
  name: string;
}
interface Directory {
  users: { id: string; name: string; role: Role }[];
  groups: { id: string; name: string }[];
}

function SharingPanel({ docId }: { docId: string }) {
  const { user } = useSession();
  const toast = useToast();
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [dir, setDir] = useState<Directory | null>(null);
  const [subject, setSubject] = useState('');
  const [level, setLevel] = useState<'view' | 'edit'>('view');
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<{ items: Grant[] }>(`/api/documents/${docId}/grants`)
      .then((r) => setGrants(r.items))
      .catch((e) => setErr(e.message));
  }, [docId]);

  useEffect(() => {
    load();
    api.get<Directory>('/api/directory').then(setDir).catch((e) => setErr(e.message));
  }, [load]);

  const [stype, sid] = subject.split(':') as ['user' | 'group', string];
  const targetUser = stype === 'user' ? dir?.users.find((u) => u.id === sid) : undefined;
  const editAllowed = user?.role === 'admin' && !(targetUser && targetUser.role === 'viewer');
  useEffect(() => {
    if (!editAllowed && level === 'edit') setLevel('view');
  }, [editAllowed, level]);

  const add = async () => {
    if (!subject) return;
    setErr(null);
    try {
      await api.put(`/api/documents/${docId}/grants`, { subjectType: stype, subjectId: sid, level });
      toast.success('Access granted');
      setSubject('');
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed');
    }
  };
  const remove = async (g: Grant) => {
    try {
      await api.del(`/api/documents/${docId}/grants/${g.subjectType}/${g.subjectId}`);
      toast.success('Access removed');
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="card">
      <h3>Sharing</h3>
      {err && <div className="alert error">{err}</div>}
      <div className="row wrap">
        <select value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Share with">
          <option value="">Share with…</option>
          {dir && (
            <>
              <optgroup label="People">
                {dir.users
                  .filter((u) => u.id !== user?.id)
                  .map((u) => (
                    <option key={u.id} value={`user:${u.id}`}>
                      {u.name} ({u.role})
                    </option>
                  ))}
              </optgroup>
              {dir.groups.length > 0 && (
                <optgroup label="Groups">
                  {dir.groups.map((g) => (
                    <option key={g.id} value={`group:${g.id}`}>
                      👥 {g.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </>
          )}
        </select>
        <select value={level} onChange={(e) => setLevel(e.target.value as 'view' | 'edit')} aria-label="Access level">
          <option value="view">Can view</option>
          {editAllowed && <option value="edit">Can edit</option>}
        </select>
        <button className="btn small primary" disabled={!subject} onClick={add}>
          Share
        </button>
      </div>
      {user?.role !== 'admin' && <p className="muted small">Editors can only give view access.</p>}
      {!grants && <div className="muted">Loading…</div>}
      {grants && grants.length === 0 && <div className="muted small">Not shared with anyone yet.</div>}
      {grants && grants.length > 0 && (
        <ul className="list">
          {grants.map((g) => (
            <li key={`${g.subjectType}:${g.subjectId}`}>
              <span>
                {g.subjectType === 'group' ? '👥 ' : '👤 '}
                {g.name}
              </span>
              <span className="badge">{g.level === 'edit' ? 'Can edit' : 'Can view'}</span>
              <button className="btn small ghost" onClick={() => remove(g)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface LinkRow {
  id: string;
  expiresAt: string;
  createdAt: string;
}

function LinksPanel({ docId }: { docId: string }) {
  const toast = useToast();
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [duration, setDuration] = useState(15);
  const [created, setCreated] = useState<{ url: string; expiresAt: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(() => {
    api
      .get<{ items: LinkRow[] }>(`/api/documents/${docId}/links`)
      .then((r) => setLinks(r.items))
      .catch((e) => setErr(e.message));
  }, [docId]);

  useEffect(() => {
    load();
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [load]);

  const create = async () => {
    setErr(null);
    try {
      const r = await api.post<{ path: string; expiresAt: string }>(`/api/documents/${docId}/links`, { durationMinutes: duration });
      setCreated({ url: `${location.origin}${r.path}`, expiresAt: r.expiresAt });
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed');
    }
  };
  const revoke = async (l: LinkRow) => {
    try {
      await api.del(`/api/documents/${docId}/links/${l.id}`);
      toast.success('Link ended');
      load();
    } catch (e) {
      toast.error(e);
    }
  };

  const active = links?.filter((l) => new Date(l.expiresAt).getTime() > now) ?? null;

  return (
    <div className="card">
      <h3>Temporary view-only links</h3>
      {err && <div className="alert error">{err}</div>}
      <div className="row wrap">
        <select value={duration} onChange={(e) => setDuration(Number(e.target.value))} aria-label="Duration">
          <option value={15}>15 minutes</option>
          <option value={60}>1 hour</option>
          <option value={1440}>24 hours</option>
        </select>
        <button className="btn small primary" onClick={create}>
          Create link
        </button>
      </div>
      {created && (
        <div className="alert success">
          <div className="small">Copy this link now. It won't be shown again.</div>
          <div className="row">
            <input readOnly value={created.url} onFocus={(e) => e.target.select()} aria-label="Share link" />
            <button
              className="btn small"
              onClick={() => navigator.clipboard?.writeText(created.url).then(() => toast.success('Copied'), () => toast.error('Copy failed'))}
            >
              Copy
            </button>
          </div>
        </div>
      )}
      {!active && <div className="muted">Loading…</div>}
      {active && active.length === 0 && <div className="muted small">No active links.</div>}
      {active && active.length > 0 && (
        <ul className="list">
          {active.map((l) => (
            <li key={l.id}>
              <span className="small">Created {formatDate(l.createdAt)}</span>
              <span className="badge">expires in {formatCountdown(new Date(l.expiresAt).getTime() - now)}</span>
              <button className="btn small danger" onClick={() => revoke(l)}>
                End now
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
