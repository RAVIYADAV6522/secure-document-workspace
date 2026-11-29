import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, checkFile, formatDate, formatSize, type DocItem } from '../api';
import { useSession, useToast } from '../session';

export function DocumentsPage() {
  const { user } = useSession();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [type, setType] = useState('');
  const [items, setItems] = useState<DocItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let cancel = false;
    setError(null);
    const params = new URLSearchParams();
    if (debounced.trim()) params.set('q', debounced.trim());
    if (type) params.set('type', type);
    api
      .get<{ items: DocItem[]; total: number }>(`/api/documents?${params}`)
      .then((r) => {
        if (cancel) return;
        setItems(r.items);
        setTotal(r.total);
      })
      .catch((e) => !cancel && setError(e.message));
    return () => {
      cancel = true;
    };
  }, [debounced, type, tick]);

  const reload = () => setTick((t) => t + 1);

  const onFile = async (file?: File) => {
    if (!file) return;
    setUploadError(null);
    const problem = checkFile(file);
    if (problem) {
      setUploadError(problem);
      return;
    }
    setUploading(true);
    try {
      await api.upload('/api/documents', file);
      toast.success(`Uploaded ${file.name}`);
      reload();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const del = async (d: DocItem) => {
    if (!confirm(`Move "${d.filename}" to the trash?`)) return;
    try {
      await api.del(`/api/documents/${d.id}`);
      toast.success('Moved to trash');
      reload();
    } catch (e) {
      toast.error(e);
    }
  };

  const canUpload = user?.role === 'admin' || user?.role === 'editor';

  return (
    <section>
      <div className="page-head">
        <h2>Documents</h2>
        {canUpload && (
          <div className="upload">
            <input ref={fileRef} type="file" accept=".pdf,.csv,.txt" hidden onChange={(e) => onFile(e.target.files?.[0])} />
            <button className="btn primary" disabled={uploading} onClick={() => fileRef.current?.click()}>
              {uploading ? 'Uploading…' : '⬆ Upload document'}
            </button>
          </div>
        )}
      </div>
      {canUpload && <p className="muted small">PDF, CSV or TXT, up to 5 MB.</p>}
      {uploadError && <div className="alert error">{uploadError}</div>}

      <div className="toolbar">
        <input className="search" placeholder="Search by filename…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="File type">
          <option value="">All types</option>
          <option value="pdf">PDF</option>
          <option value="csv">CSV</option>
          <option value="txt">TXT</option>
        </select>
        <span className="muted small">{items ? `${total} document${total === 1 ? '' : 's'}` : ''}</span>
      </div>

      {error && (
        <div className="alert error">
          {error} <button className="btn small ghost" onClick={reload}>Retry</button>
        </div>
      )}
      {!items && !error && <div className="muted pad">Loading documents…</div>}
      {items && items.length === 0 && (
        <div className="empty">
          {debounced || type ? 'No documents match your search.' : canUpload ? 'No documents yet. Upload your first one.' : 'Nothing has been shared with you yet.'}
        </div>
      )}
      {items && items.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th className="hide-sm">Owner</th>
                <th className="hide-sm">Size</th>
                <th className="hide-sm">Updated</th>
                <th className="hide-sm">Ver.</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {items.map((d) =>
                d.tombstone ? (
                  <tr key={d.id} className="tombstone">
                    <td>
                      <span className="strike">{d.filename}</span>
                      <div className="small">
                        🗑 Deleted by {d.deletedByName ?? 'someone'} on {formatDate(d.deletedAt)}
                      </div>
                    </td>
                    <td>
                      <span className="badge">{d.fileType}</span>
                    </td>
                    <td className="hide-sm" colSpan={4}>
                      In trash
                    </td>
                    <td></td>
                  </tr>
                ) : (
                  <tr key={d.id}>
                    <td>
                      <Link to={`/documents/${d.id}`}>{d.filename}</Link>
                    </td>
                    <td>
                      <span className="badge">{d.fileType}</span>
                    </td>
                    <td className="hide-sm">{d.ownerName}</td>
                    <td className="hide-sm">{formatSize(d.size)}</td>
                    <td className="hide-sm">{formatDate(d.updatedAt)}</td>
                    <td className="hide-sm">v{d.currentVersion}</td>
                    <td className="actions">
                      <Link className="btn small" to={`/documents/${d.id}`}>
                        Open
                      </Link>
                      {d.permissions.canView && (
                        <a className="btn small ghost" href={`/api/documents/${d.id}/download`}>
                          Download
                        </a>
                      )}
                      {d.permissions.canDelete && (
                        <button className="btn small danger" onClick={() => del(d)}>
                          Delete
                        </button>
                      )}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
