import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { DataTable, PageHead } from '../components/layout';
import { LoadingRegion, SkeletonTable } from '../components/states';

type Grant = {
  id: string;
  role: 'WRITER' | 'EDITOR';
  grantedAt: string;
  user: { id: string; email: string; name: string | null };
};

/**
 * Who can write for the blog (/api/platform/blog-access).
 *
 * Platform admins are always editors and are not listed. Everyone else needs a
 * BookAIHub account first; a writer can sign up without creating a studio.
 */
export default function BlogTeam() {
  const [items, setItems] = useState<Grant[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'WRITER' | 'EDITOR'>('WRITER');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<{ items: Grant[] }>('/api/platform/blog-access')
      .then((r) => setItems(r.items))
      .catch(() => setError('Could not load the blog team.'));
  }, []);
  useEffect(load, [load]);

  async function grant(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.post('/api/platform/blog-access', { email: email.trim(), role });
      setNotice(`${email.trim()} is now ${role === 'EDITOR' ? 'an editor' : 'a writer'}. They sign in and open /blog-editor.`);
      setEmail('');
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not give access.');
    } finally {
      setBusy(false);
    }
  }

  async function change(g: Grant, next: 'WRITER' | 'EDITOR') {
    setError(null);
    try {
      await api.post('/api/platform/blog-access', { email: g.user.email, role: next });
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the role.');
    }
  }

  async function revoke(g: Grant) {
    if (!window.confirm(`Remove ${g.user.email} from the blog? Their posts stay.`)) return;
    setError(null);
    try {
      await api.del(`/api/platform/blog-access/${g.user.id}`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove access.');
    }
  }

  return (
    <>
      <PageHead
        title="Blog team"
        lede="Writers draft posts; editors also publish, schedule, and manage authors and categories. Platform admins are always editors."
        actions={
          <a className="button-link" href="/blog-editor">
            Open the blog editor
          </a>
        }
      />

      <form className="card blog-grant" onSubmit={grant}>
        <div className="form-row">
          <div>
            <label htmlFor="grantEmail">Email of their BookAIHub account</label>
            <input id="grantEmail" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="writer@agency.com" />
          </div>
          <div style={{ flex: '0 1 180px' }}>
            <label htmlFor="grantRole">Role</label>
            <select id="grantRole" value={role} onChange={(e) => setRole(e.target.value as 'WRITER' | 'EDITOR')}>
              <option value="WRITER">Writer</option>
              <option value="EDITOR">Editor</option>
            </select>
          </div>
        </div>
        <button type="submit" className="primary" disabled={busy || !email.trim()}>
          Give access
        </button>
        <p className="tiny muted">
          No account yet? Send them to <strong>/blog-editor</strong> on the dashboard to create a writer account (no studio), then add them here.
        </p>
      </form>

      {notice && <div className="blog-note">{notice}</div>}
      {error && <div className="err">{error}</div>}

      {!items ? (
        <LoadingRegion label="Loading the blog team">
          <SkeletonTable rows={3} cols={3} />
        </LoadingRegion>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p className="empty-title">Nobody besides platform admins yet.</p>
        </div>
      ) : (
        <DataTable
          caption="Blog team"
          head={
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th>Since</th>
              <th />
            </tr>
          }
        >
          {items.map((g) => (
            <tr key={g.id}>
              <td>
                <strong>{g.user.name || g.user.email}</strong>
                {g.user.name && <div className="tiny muted">{g.user.email}</div>}
              </td>
              <td>
                <select aria-label={`Role for ${g.user.email}`} value={g.role} onChange={(e) => void change(g, e.target.value as 'WRITER' | 'EDITOR')}>
                  <option value="WRITER">Writer</option>
                  <option value="EDITOR">Editor</option>
                </select>
              </td>
              <td>{new Date(g.grantedAt).toLocaleDateString()}</td>
              <td>
                <button className="link danger" onClick={() => void revoke(g)}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </DataTable>
      )}
    </>
  );
}
