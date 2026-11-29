import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDate, type DocItem } from '../api';
import { useToast } from '../session';

export function TrashPage() {
  const toast = useToast();
  const [items, setItems] = useState<DocItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);

  useEffect(() => {
    let cancel = false;
    setError(null);
    api
      .get<{ items: DocItem[] }>('/api/documents/trash')
      .then((r) => !cancel && setItems(r.items))
      .catch((e) => !cancel && setError(e.message));
    return () => {
      cancel = true;
    };
  }, [tick]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
    } catch (e) {
      toast.error(e);
    }
    reload();
  };

  return (
    <section>
      <div className="page-head">
        <h2>Trash</h2>
      </div>
      <p className="muted small">Documents in the trash are permanently deleted after 7 days.</p>
      {error && <div className="alert error">{error}</div>}
      {!items && !error && <div className="muted pad">Loading…</div>}
      {items && items.length === 0 && <div className="empty">The trash is empty.</div>}
      {items && items.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th className="hide-sm">Owner</th>
                <th>Deleted</th>
                <th className="hide-sm">Purged on</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {items.map((d) => (
                <tr key={d.id}>
                  <td>
                    {d.filename} <span className="badge">{d.fileType}</span>
                  </td>
                  <td className="hide-sm">{d.ownerName}</td>
                  <td>
                    <div className="small">
                      by {d.deletedByName}
                      <br />
                      {formatDate(d.deletedAt)}
                    </div>
                  </td>
                  <td className="hide-sm small">{formatDate(d.purgeAt)}</td>
                  <td className="actions">
                    {d.permissions.canView && (
                      <Link className="btn small" to={`/documents/${d.id}`}>
                        Open
                      </Link>
                    )}
                    {d.permissions.canRestore && (
                      <button className="btn small primary" onClick={() => act(() => api.post(`/api/documents/${d.id}/restore`), 'Restored')}>
                        Restore
                      </button>
                    )}
                    {d.permissions.canPurge && (
                      <button
                        className="btn small danger"
                        onClick={() =>
                          confirm(`Permanently delete "${d.filename}" and all its versions? This cannot be undone.`) &&
                          act(() => api.del(`/api/documents/${d.id}/permanent`), 'Permanently deleted')
                        }
                      >
                        Delete forever
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
