import { useCallback, useEffect, useState } from 'react';
import { api, type Role } from '../api';
import { useSession, useToast } from '../session';

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
}
interface GroupRow {
  id: string;
  name: string;
  members: { id: string; name: string; role: Role }[];
}

export function AdminPage() {
  const { user } = useSession();
  const toast = useToast();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [groups, setGroups] = useState<GroupRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newGroup, setNewGroup] = useState('');
  const [pick, setPick] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    setError(null);
    Promise.all([api.get<{ items: UserRow[] }>('/api/admin/users'), api.get<{ items: GroupRow[] }>('/api/admin/groups')])
      .then(([u, g]) => {
        setUsers(u.items);
        setGroups(g.items);
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  if (user?.role !== 'admin') return <div className="empty">Only admins can see this page.</div>;

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
    } catch (e) {
      toast.error(e);
    }
    load();
  };

  return (
    <section>
      <div className="page-head">
        <h2>Admin</h2>
      </div>
      {error && <div className="alert error">{error}</div>}
      <div className="grid">
        <div className="card">
          <h3>Users and roles</h3>
          <p className="muted small">Role changes take effect on the user's very next action, even if they are signed in.</p>
          {!users && <div className="muted">Loading…</div>}
          {users && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th className="hide-sm">Email</th>
                    <th>Role</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>{u.name}</td>
                      <td className="hide-sm">{u.email}</td>
                      <td>
                        <select
                          value={u.role}
                          disabled={u.id === user.id}
                          title={u.id === user.id ? 'You cannot change your own role' : undefined}
                          onChange={(e) => act(() => api.patch(`/api/admin/users/${u.id}/role`, { role: e.target.value }), `${u.name} is now ${e.target.value}`)}
                          aria-label={`Role for ${u.name}`}
                        >
                          <option value="admin">admin</option>
                          <option value="editor">editor</option>
                          <option value="viewer">viewer</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <h3>Groups</h3>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newGroup.trim()) return;
              void act(() => api.post('/api/admin/groups', { name: newGroup.trim() }), 'Group created').then(() => setNewGroup(''));
            }}
          >
            <input placeholder="New group name" value={newGroup} onChange={(e) => setNewGroup(e.target.value)} aria-label="New group name" />
            <button className="btn small primary" disabled={!newGroup.trim()}>
              Create
            </button>
          </form>
          {!groups && <div className="muted">Loading…</div>}
          {groups && groups.length === 0 && <div className="muted small">No groups yet.</div>}
          {groups?.map((g) => (
            <div key={g.id} className="group">
              <div className="row between">
                <strong>👥 {g.name}</strong>
                <button
                  className="btn small danger"
                  onClick={() => confirm(`Delete group "${g.name}"? Access shared through it is removed.`) && act(() => api.del(`/api/admin/groups/${g.id}`), 'Group deleted')}
                >
                  Delete
                </button>
              </div>
              <ul className="list">
                {g.members.length === 0 && <li className="muted small">No members</li>}
                {g.members.map((m) => (
                  <li key={m.id}>
                    <span>
                      {m.name} <span className={`badge role-${m.role}`}>{m.role}</span>
                    </span>
                    <button className="btn small ghost" onClick={() => act(() => api.del(`/api/admin/groups/${g.id}/members/${m.id}`), `Removed ${m.name}`)}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
              <div className="row">
                <select value={pick[g.id] ?? ''} onChange={(e) => setPick((p) => ({ ...p, [g.id]: e.target.value }))} aria-label={`Add member to ${g.name}`}>
                  <option value="">Add member…</option>
                  {users
                    ?.filter((u) => !g.members.some((m) => m.id === u.id))
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role})
                      </option>
                    ))}
                </select>
                <button
                  className="btn small"
                  disabled={!pick[g.id]}
                  onClick={() =>
                    act(() => api.post(`/api/admin/groups/${g.id}/members`, { userId: pick[g.id] }), 'Member added').then(() => setPick((p) => ({ ...p, [g.id]: '' })))
                  }
                >
                  Add
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
