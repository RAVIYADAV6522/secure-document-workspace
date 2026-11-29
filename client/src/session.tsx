import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, request, type User } from './api';

interface SessionValue {
  user: User | null;
  groups: { id: string; name: string }[];
  loading: boolean;
  refresh: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  clear: () => void;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const r = await request<{ user: User; groups: { id: string; name: string }[] }>('/api/auth/me', { skip401: true });
      setUser(r.user);
      setGroups(r.groups);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setUser(null);
        setGroups([]);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = async (email: string, password: string) => {
    await request('/api/auth/login', { method: 'POST', body: { email, password }, skip401: true });
    await refresh();
  };
  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => undefined);
    setUser(null);
    setGroups([]);
  };
  const clear = () => {
    setUser(null);
    setGroups([]);
  };

  return <Ctx.Provider value={{ user, groups, loading, refresh, login, logout, clear }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside provider');
  return v;
}

// ---- Toasts ----
interface Toast {
  id: number;
  kind: 'error' | 'success';
  text: string;
}
const ToastCtx = createContext<(kind: Toast['kind'], text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const push = useContext(ToastCtx);
  return {
    error: (e: unknown) => push('error', e instanceof Error ? e.message : String(e)),
    success: (t: string) => push('success', t),
  };
}
