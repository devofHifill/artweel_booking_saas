import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, DataTable, Icon, LoadingRegion, Modal, PageHead, SkeletonTable } from './host';
import { ImageLibrary } from './ImageLibrary';
import { useBlogMe } from './BlogApp';
import { slugify, type BlogAuthor, type BlogCategory } from './types';

/** Editors only (the server enforces it). */

export function Authors() {
  const me = useBlogMe();
  const [items, setItems] = useState<BlogAuthor[] | null>(null);
  const [editing, setEditing] = useState<BlogAuthor | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<{ items: BlogAuthor[] }>('/api/blog-admin/authors')
      .then((r) => setItems(r.items))
      .catch(() => setError('Could not load the authors.'));
  }, []);
  useEffect(load, [load]);

  async function remove(a: BlogAuthor) {
    if (!window.confirm(`Delete ${a.name}? Their posts stay, without an author.`)) return;
    try {
      await api.del(`/api/blog-admin/authors/${a.id}`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete.');
    }
  }

  return (
    <>
      <PageHead
        title="Authors"
        lede="Who a post is by, shown on the post and on an author page. Real names and roles help readers and search engines trust the post."
        actions={
          <button className="primary" onClick={() => setEditing('new')}>
            <Icon name="plus" />
            New author
          </button>
        }
      />
      {error && <div className="err">{error}</div>}
      {!items ? (
        <LoadingRegion label="Loading authors">
          <SkeletonTable rows={3} cols={3} />
        </LoadingRegion>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p className="empty-title">No authors yet.</p>
        </div>
      ) : (
        <DataTable
          caption="Authors"
          head={
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Posts</th>
              <th />
            </tr>
          }
        >
          {items.map((a) => (
            <tr key={a.id}>
              <td>
                <div className="row-cell">
                  {a.avatarUrl && <img className="blog-avatar" src={a.avatarUrl.replace(/-1600\.webp$/, '-800.webp')} alt="" />}
                  <div>
                    <strong>{a.name}</strong>
                    <div className="tiny muted">
                      <a href={`${me.blog.url.replace(/\/$/, '')}/author/${a.slug}`} target="_blank" rel="noopener">
                        /author/{a.slug}
                      </a>
                    </div>
                  </div>
                </div>
              </td>
              <td>{a.role || <span className="muted">—</span>}</td>
              <td>{a.postCount ?? 0}</td>
              <td>
                <div className="row-actions">
                  <button className="link" onClick={() => setEditing(a)}>
                    Edit
                  </button>
                  <button className="link danger" onClick={() => void remove(a)}>
                    Delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </DataTable>
      )}
      {editing && (
        <AuthorForm
          author={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </>
  );
}

function AuthorForm({ author, onClose, onSaved }: { author: BlogAuthor | null; onClose: () => void; onSaved: () => void }) {
  const me = useBlogMe();
  const [name, setName] = useState(author?.name ?? '');
  const [slug, setSlug] = useState(author?.slug ?? '');
  const [role, setRole] = useState(author?.role ?? '');
  const [location, setLocation] = useState(author?.location ?? '');
  const [bio, setBio] = useState(author?.bio ?? '');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(author?.avatarUrl ?? null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // Only the slug is lower-cased. Name, role, location and bio are sent as
    // typed, so "Kolkata, West Bengal" stays that way.
    const body = {
      name: name.trim(),
      role: role.trim(),
      location: location.trim(),
      bio: bio.trim(),
      avatarUrl,
      ...(slug.trim() ? { slug: slug.trim() } : {}),
    };
    try {
      if (author) await api.patch(`/api/blog-admin/authors/${author.id}`, body);
      else await api.post('/api/blog-admin/authors', body);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
      setBusy(false);
    }
  }

  if (picking) {
    return (
      <ImageLibrary
        title="Author photo"
        requireAlt={false}
        onClose={() => setPicking(false)}
        onPick={(image) => {
          setAvatarUrl(image.url);
          setPicking(false);
        }}
      />
    );
  }

  return (
    <Modal
      title={author ? 'Edit author' : 'New author'}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="authorForm" className="primary" disabled={busy || !name.trim()}>
            Save
          </button>
        </>
      }
    >
      <form id="authorForm" onSubmit={submit} className="blog-form">
        <label htmlFor="authorName">Name</label>
        <input id="authorName" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="authorSlug">Author page URL (slug)</label>
        <div className="blog-slug">
          <span className="muted">{me.blog.basePath}/author/</span>
          <input
            id="authorSlug"
            value={slug}
            maxLength={80}
            placeholder="Made from the name if empty"
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            onBlur={() => setSlug(slugify(slug))}
          />
        </div>
        <p className="tiny muted">
          Part of a web address, so it is always lower case with hyphens. This is not a postal address — for that, use Location below.
        </p>
        {name.trim() && slugify(slug) !== slugify(name) && (
          <button type="button" className="link tiny" onClick={() => setSlug(slugify(name))}>
            Make it match the name
          </button>
        )}
        {author && slugify(slug) !== author.slug && (
          <p className="tiny muted">{`${me.blog.basePath}/author/${author.slug} will redirect here (301) once you save.`}</p>
        )}
        <label htmlFor="authorRole">Role</label>
        <input id="authorRole" value={role} maxLength={120} placeholder="e.g. Studio owner, 12 years teaching" onChange={(e) => setRole(e.target.value)} />
        <label htmlFor="authorLocation">Location</label>
        <input
          id="authorLocation"
          value={location}
          maxLength={120}
          placeholder="e.g. Kolkata, West Bengal — optional"
          onChange={(e) => setLocation(e.target.value)}
        />
        <label htmlFor="authorBio">Short bio</label>
        <textarea id="authorBio" rows={4} value={bio} maxLength={1000} onChange={(e) => setBio(e.target.value)} />
        <label>Photo</label>
        <div className="row-cell">
          {avatarUrl && <img className="blog-avatar" src={avatarUrl.replace(/-1600\.webp$/, '-800.webp')} alt="" />}
          <button type="button" onClick={() => setPicking(true)}>
            {avatarUrl ? 'Replace' : 'Choose a photo'}
          </button>
          {avatarUrl && (
            <button type="button" className="link danger" onClick={() => setAvatarUrl(null)}>
              Remove
            </button>
          )}
        </div>
        {error && <div className="err">{error}</div>}
      </form>
    </Modal>
  );
}

export function Categories() {
  const me = useBlogMe();
  const [items, setItems] = useState<BlogCategory[] | null>(null);
  const [editing, setEditing] = useState<BlogCategory | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<{ items: BlogCategory[] }>('/api/blog-admin/categories')
      .then((r) => setItems(r.items))
      .catch(() => setError('Could not load the categories.'));
  }, []);
  useEffect(load, [load]);

  async function remove(c: BlogCategory) {
    if (!window.confirm(`Delete "${c.name}"? Its posts stay, without a category.`)) return;
    try {
      await api.del(`/api/blog-admin/categories/${c.id}`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete.');
    }
  }

  return (
    <>
      <PageHead
        title="Categories"
        lede="A few broad topics. Each one gets its own page on the blog, so keep the list short."
        actions={
          <button className="primary" onClick={() => setEditing('new')}>
            <Icon name="plus" />
            New category
          </button>
        }
      />
      {error && <div className="err">{error}</div>}
      {!items ? (
        <LoadingRegion label="Loading categories">
          <SkeletonTable rows={3} cols={3} />
        </LoadingRegion>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p className="empty-title">No categories yet.</p>
        </div>
      ) : (
        <DataTable
          caption="Categories"
          head={
            <tr>
              <th>Name</th>
              <th>Description</th>
              <th>Posts</th>
              <th />
            </tr>
          }
        >
          {items.map((c) => (
            <tr key={c.id}>
              <td>
                <strong>{c.name}</strong>
                <div className="tiny muted">
                  <a href={`${me.blog.url.replace(/\/$/, '')}/category/${c.slug}`} target="_blank" rel="noopener">
                    /category/{c.slug}
                  </a>
                </div>
              </td>
              <td className="blog-desc-cell">{c.description || <span className="muted">—</span>}</td>
              <td>{c.postCount ?? 0}</td>
              <td>
                <div className="row-actions">
                  <button className="link" onClick={() => setEditing(c)}>
                    Edit
                  </button>
                  <button className="link danger" onClick={() => void remove(c)}>
                    Delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </DataTable>
      )}
      {editing && (
        <CategoryForm
          category={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </>
  );
}

function CategoryForm({ category, onClose, onSaved }: { category: BlogCategory | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(category?.name ?? '');
  const [slug, setSlug] = useState(category?.slug ?? '');
  const [description, setDescription] = useState(category?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), description: description.trim(), ...(slug.trim() ? { slug: slug.trim() } : {}) };
    try {
      if (category) await api.patch(`/api/blog-admin/categories/${category.id}`, body);
      else await api.post('/api/blog-admin/categories', body);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.');
      setBusy(false);
    }
  }

  return (
    <Modal
      title={category ? 'Edit category' : 'New category'}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="categoryForm" className="primary" disabled={busy || !name.trim()}>
            Save
          </button>
        </>
      }
    >
      <form id="categoryForm" onSubmit={submit} className="blog-form">
        <label htmlFor="catName">Name</label>
        <input id="catName" autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="catSlug">Address</label>
        <input id="catSlug" value={slug} maxLength={80} placeholder="Made from the name if empty" onChange={(e) => setSlug(e.target.value.toLowerCase())} />
        <label htmlFor="catDesc">Description</label>
        <textarea id="catDesc" rows={3} value={description} maxLength={500} placeholder="Shown at the top of the category page." onChange={(e) => setDescription(e.target.value)} />
        {error && <div className="err">{error}</div>}
      </form>
    </Modal>
  );
}
