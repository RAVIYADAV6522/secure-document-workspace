import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { formatCountdown, formatSize, type FileType } from '../api';
import { TextView } from './Preview';

interface Meta {
  filename: string;
  fileType: FileType;
  size: number;
  expiresAt: string;
  serverNow: string;
}

/**
 * Anonymous, view-only page for a temporary link. No session and no navigation.
 * When the link expires or is ended, the loaded content is discarded.
 */
export function SharePage() {
  const { token } = useParams<{ token: string }>();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const skew = useRef(0); // serverNow - clientNow
  const blobRef = useRef<string | null>(null);

  const expire = useCallback((message: string) => {
    if (blobRef.current) URL.revokeObjectURL(blobRef.current);
    blobRef.current = null;
    setBlobUrl(null);
    setText(null);
    setEnded(message);
  }, []);

  const handleFail = useCallback(
    async (res: Response) => {
      let msg = 'This link has expired.';
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch {
        /* ignore */
      }
      if (res.status === 410) expire(msg);
      else if (res.status === 404) expire('This link is not valid.');
      else setError(msg);
    },
    [expire],
  );

  const fetchMeta = useCallback(async () => {
    try {
      const res = await fetch(`/api/public/links/${token}`, { cache: 'no-store', credentials: 'omit' });
      if (!res.ok) {
        await handleFail(res);
        return null;
      }
      const m = (await res.json()) as Meta;
      skew.current = new Date(m.serverNow).getTime() - Date.now();
      setMeta(m);
      return m;
    } catch {
      setError('Cannot reach the server.');
      return null;
    }
  }, [token, handleFail]);

  // Initial load: meta then content.
  useEffect(() => {
    let cancel = false;
    (async () => {
      const m = await fetchMeta();
      if (!m || cancel) return;
      const res = await fetch(`/api/public/links/${token}/content`, { cache: 'no-store', credentials: 'omit' });
      if (cancel) return;
      if (!res.ok) {
        await handleFail(res);
        return;
      }
      if (m.fileType === 'pdf') {
        const url = URL.createObjectURL(await res.blob());
        if (cancel) {
          URL.revokeObjectURL(url);
          return;
        }
        blobRef.current = url;
        setBlobUrl(url);
      } else {
        setText(await res.text());
      }
    })();
    return () => {
      cancel = true;
      if (blobRef.current) URL.revokeObjectURL(blobRef.current);
      blobRef.current = null;
    };
  }, [token, fetchMeta, handleFail]);

  // Countdown every second, and poll the server every 10 s (that catches early revocation).
  useEffect(() => {
    if (ended) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    const p = setInterval(() => void fetchMeta(), 10_000);
    return () => {
      clearInterval(t);
      clearInterval(p);
    };
  }, [ended, fetchMeta]);

  const remaining = meta ? new Date(meta.expiresAt).getTime() - (now + skew.current) : null;
  useEffect(() => {
    if (remaining != null && remaining <= 0 && !ended) expire('This link has expired.');
  }, [remaining, ended, expire]);

  return (
    <div className="share-page">
      <header className="topbar">
        <div className="brand">📁 Secure Docs, shared document</div>
        {meta && !ended && remaining != null && <span className="badge warn">Expires in {formatCountdown(remaining)}</span>}
      </header>
      <main className="content">
        {ended ? (
          <div className="expired card">
            <div className="big">⏱</div>
            <h2>{ended}</h2>
            <p className="muted">Access to this document has ended. Ask the person who shared it for a new link.</p>
          </div>
        ) : error ? (
          <div className="alert error">{error}</div>
        ) : !meta ? (
          <div className="muted pad">Loading…</div>
        ) : (
          <>
            <div className="page-head">
              <h2 className="break">{meta.filename}</h2>
              <span className="muted small">
                {meta.fileType.toUpperCase()} · {formatSize(meta.size)}
              </span>
            </div>
            <div className="alert info">View-only link. Editing, sharing and browsing are not available.</div>
            <div className="card viewer" onContextMenu={(e) => e.preventDefault()}>
              {meta.fileType === 'pdf' ? (
                blobUrl ? (
                  <iframe className="pdf-frame" src={`${blobUrl}#toolbar=0`} title="Shared PDF" />
                ) : (
                  <div className="muted">Loading document…</div>
                )
              ) : text != null ? (
                <TextView text={text} fileType={meta.fileType} />
              ) : (
                <div className="muted">Loading document…</div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
