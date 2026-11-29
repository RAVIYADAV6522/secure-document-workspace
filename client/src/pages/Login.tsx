import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useSession } from '../session';

const DEMO = [
  { name: 'Alice', email: 'alice@example.com', role: 'admin' },
  { name: 'Bob', email: 'bob@example.com', role: 'editor' },
  { name: 'Charlie', email: 'charlie@example.com', role: 'editor' },
  { name: 'David', email: 'david@example.com', role: 'viewer' },
];
const PW = 'Password123!';

export function LoginPage() {
  const { user, login, loading } = useSession();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!loading && user) return <Navigate to="/documents" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email || !password) {
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    try {
      await login(email, password);
      navigate('/documents');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit} noValidate>
        <h1>Secure Document Workspace</h1>
        <p className="muted">Sign in to continue</p>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        {error && <div className="alert error">{error}</div>}
        <button className="btn primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <div className="demo">
          <div className="muted small">Demo accounts (password {PW}):</div>
          <div className="demo-buttons">
            {DEMO.map((d) => (
              <button
                type="button"
                key={d.email}
                className="btn small ghost"
                onClick={() => {
                  setEmail(d.email);
                  setPassword(PW);
                }}
              >
                {d.name} <span className={`badge role-${d.role}`}>{d.role}</span>
              </button>
            ))}
          </div>
        </div>
      </form>
    </div>
  );
}
