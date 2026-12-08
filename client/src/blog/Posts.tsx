import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { DataTable, Modal, PageHead, Pager, StatusPill, Tabs, Toolbar } from '../components/layout';
import { LoadingRegion, SkeletonTable } from '../components/states';
import { Icon } from '../components/Icon';
import { STATE_LABEL, dateTime, shortDate, type BlogAuthor, type BlogCategory, type Post, type PostSummary } from './types';

const TABS = [
  { id: '', label: 'All' },
  { id: 'DRAFT', label: 'Drafts' },
  { id: 'SCHEDULED', label: 'Scheduled' },
  { id: 'LIVE', label: 'Live' },
  { id: 'ARCHIVED', label: 'Archived' },
];

const PER_PAGE = 25;

export default function Posts() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const q = params.get('q') ?? '';
  const categoryId = params.get('categoryId') ?? '';
  const authorId = params.get('authorId') ?? '';
  const page = Number(params.get('page') ?? 1) || 1;

  const [data, setData] = useState<{ items: PostSummary[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authors, setAuthors] = useState<BlogAuthor[]>([]);
  const [categories, setCategories] = useState<BlogCategory[]>([]);
  const [search, setSearch] = useState(q);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api.get<{ items: BlogAuthor[] }>('/api/blog-admin/authors').then((r) => setAuthors(r.items)).catch(() => {});
    api.get<{ items: BlogCategory[] }>('/api/blog-admin/categories').then((r) => setCategories(r.items)).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    const query = new URLSearchParams({ page: String(page), perPage: String(PER_PAGE) });
    if (status) query.set('status', status);
    if (q) query.set('q', q);
    if (categoryId) query.set('categoryId', categoryId);
    if (authorId) query.set('authorId', authorId);
    setData(null);
    api
      .get<{ items: PostSummary[]; total: number }>(`/api/blog-admin/posts?${query}`)
      .then((r) => !cancelled && setData(r))
      .catch(() => !cancelled && setError('Could not load the posts.'));
    return () => {
      cancelled = true;
    };
  }, [status, q, categoryId, authorId, page]);

  function update(changes: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next);
  }

  return (
    <>
      <PageHead
        title="Posts"
        actions={
          <button className="primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            New post
          </button>
        }
      />

      <Tabs items={TABS} active={status} onChange={(id) => update({ status: id })} label="Post status" />

      <Toolbar>
        <form
          className="blog-search"
          onSubmit={(e) => {
            e.preventDefault();
            update({ q: search.trim() });
          }}
        >
          <input
            type="search"
            placeholder="Search titles"
            aria-label="Search titles"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </form>
        <select aria-label="Category" value={categoryId} onChange={(e) => update({ categoryId: e.target.value })}>
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select aria-label="Author" value={authorId} onChange={(e) => update({ authorId: e.target.value })}>
          <option value="">All authors</option>
          {authors.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </Toolbar>

      {error && <div className="err">{error}</div>}

      {!data ? (
        <LoadingRegion label="Loading posts">
          <SkeletonTable rows={6} cols={5} />
        </LoadingRegion>
      ) : data.items.length === 0 ? (
        <div className="empty-state">
          <span className="empty-mark" aria-hidden="true">✎</span>
          <p className="empty-title">
            {status || q || categoryId || authorId ? 'No posts match.' : 'No posts yet. Start with "New post".'}
          </p>
        </div>
      ) : (
        <>
          <DataTable
            caption="Blog posts"
            head={
              <tr>
                <th>Title</th>
                <th>Status</th>
                <th>Author</th>
                <th>Category</th>
                <th>Published</th>
                <th>Updated</th>
              </tr>
            }
          >
            {data.items.map((post) => (
              <tr key={post.id}>
                <td>
                  <Link to={`/blog-editor/posts/${post.id}`} className="blog-row-title">
                    {post.title}
                  </Link>
                  <div className="tiny muted">/{post.slug}</div>
                </td>
                <td>
                  <StatusPill status={post.state}>{STATE_LABEL[post.state]}</StatusPill>
                  {post.state === 'SCHEDULED' && <div className="tiny muted">{dateTime(post.publishedAt)}</div>}
                </td>
                <td>{post.author?.name ?? <span className="muted">—</span>}</td>
                <td>{post.category?.name ?? <span className="muted">—</span>}</td>
                <td>{post.state === 'PUBLISHED' || post.state === 'ARCHIVED' ? shortDate(post.publishedAt) : '—'}</td>
                <td>{shortDate(post.updatedAt)}</td>
              </tr>
            ))}
          </DataTable>
          <Pager page={page} pageSize={PER_PAGE} total={data.total} onPage={(p) => update({ page: String(p) })} noun="posts" />
        </>
      )}

      {creating && <NewPost onClose={() => setCreating(false)} />}
    </>
  );
}

function NewPost({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { post } = await api.post<{ post: Post }>('/api/blog-admin/posts', { title: title.trim() });
      navigate(`/blog-editor/posts/${post.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the post.');
      setBusy(false);
    }
  }

  return (
    <Modal
      title="New post"
      subtitle="It starts as a draft. You can change the title and address later."
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="newPostForm" className="primary" disabled={busy || !title.trim()}>
            Create draft
          </button>
        </>
      }
    >
      <form id="newPostForm" onSubmit={create}>
        <label htmlFor="newPostTitle">Title</label>
        <input
          id="newPostTitle"
          autoFocus
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          style={{ width: '100%' }}
        />
        {error && <div className="err">{error}</div>}
      </form>
    </Modal>
  );
}
