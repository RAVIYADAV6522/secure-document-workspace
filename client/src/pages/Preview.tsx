import { useEffect, useState } from 'react';
import { parseCsv, request, type FileType } from '../api';

export function TextView({ text, fileType }: { text: string; fileType: FileType }) {
  if (fileType === 'csv') {
    const rows = parseCsv(text);
    if (rows.length === 0) return <div className="muted">Empty file.</div>;
    const [head, ...body] = rows;
    return (
      <div className="table-wrap preview-table">
        <table>
          <thead>
            <tr>
              {head.map((h, i) => (
                <th key={i}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length >= 200 && <div className="muted small">Showing the first 200 rows.</div>}
      </div>
    );
  }
  return <pre className="text-preview">{text}</pre>;
}

/** Preview for signed-in users: the URL already goes through server authorization. */
export function Preview({ url, fileType }: { url: string; fileType: FileType }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (fileType === 'pdf') return;
    let cancel = false;
    setText(null);
    setError(null);
    request<string>(url)
      .then((t) => !cancel && setText(typeof t === 'string' ? t : JSON.stringify(t, null, 2)))
      .catch((e) => !cancel && setError(e.message));
    return () => {
      cancel = true;
    };
  }, [url, fileType]);

  if (fileType === 'pdf') return <iframe className="pdf-frame" src={url} title="PDF preview" />;
  if (error) return <div className="alert error">{error}</div>;
  if (text == null) return <div className="muted">Loading preview…</div>;
  return <TextView text={text} fileType={fileType} />;
}
