import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, EDITOR_BASE, LoadingRegion, Modal, SkeletonList, StatusPill } from './host';
import { useBlogMe } from './BlogApp';
import { RichText } from './RichText';
import { ImageLibrary } from './ImageLibrary';
import {
  STATE_LABEL,
  dateTime,
  draftOf,
  slugify,
  type BlogAuthor,
  type BlogCategory,
  type BlogTag,
  type Post,
  type PostDraft,
  type Revision,
} from './types';

const AUTOSAVE_MS = 20_000;

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: Date }
  | { kind: 'error'; message: string; fields?: { field: string; message: string }[] }
  | { kind: 'conflict' };

/**
 * One post: body on the left, everything about it on the right.
 *
 * Saving: drafts autosave every 20 s. A LIVE post never autosaves — every
 * save of it changes the public page, so that is always a deliberate click.
 * Every save carries the `updatedAt` it started from, so two people editing
 * the same post get a conflict instead of silently overwriting each other.
 */
export default function PostEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const me = useBlogMe();
  const editor = me.role === 'EDITOR';

  const [post, setPost] = useState<Post | null>(null);
  const [draft, setDraft] = useState<PostDraft | null>(null);
  const [bodyKey, setBodyKey] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [authors, setAuthors] = useState<BlogAuthor[]>([]);
  const [categories, setCategories] = useState<BlogCategory[]>([]);
  const [tags, setTags] = useState<BlogTag[]>([]);
  const [dialog, setDialog] = useState<null | 'schedule' | 'revisions' | 'cover' | 'og' | 'delete' | 'slug'>(null);
  /** Stable, so an open Modal does not re-run its focus effect on every render. */
  const closeDialog = useCallback(() => setDialog(null), []);

  const dirty = useMemo(() => !!post && !!draft && JSON.stringify(draft) !== JSON.stringify(draftOf(post)), [post, draft]);
  /** Writers edit drafts only; the server enforces it too. */
  const canEdit = !!post && (editor || post.status === 'DRAFT');
  const wasPublic = !!post && (post.status === 'PUBLISHED' || post.status === 'ARCHIVED') && !!post.publishedAt && new Date(post.publishedAt) <= new Date();

  const load = useCallback(async () => {
    try {
      const { post: p } = await api.get<{ post: Post }>(`/api/blog-admin/posts/${id}`);
      setPost(p);
      setDraft(draftOf(p));
      setBodyKey((k) => k + 1);
      setSave({ kind: 'idle' });
    } catch (err) {
      setLoadError(err instanceof ApiError && err.status === 404 ? 'No such post.' : 'Could not load the post.');
    }
  }, [id]);

  useEffect(() => {
    void load();
    api.get<{ items: BlogAuthor[] }>('/api/blog-admin/authors').then((r) => setAuthors(r.items)).catch(() => {});
    api.get<{ items: BlogCategory[] }>('/api/blog-admin/categories').then((r) => setCategories(r.items)).catch(() => {});
    api.get<{ items: BlogTag[] }>('/api/blog-admin/tags').then((r) => setTags(r.items)).catch(() => {});
  }, [load]);

  // Latest values for the autosave timer and the leave-page guard.
  const latest = useRef({ post, draft, dirty, save });
  latest.current = { post, draft, dirty, save };

  /** Saves the draft. Returns the saved post, or null if it did not save. */
  const doSave = useCallback(async (): Promise<Post | null> => {
    const { post: p, draft: d, save: s } = latest.current;
    if (!p || !d || s.kind === 'saving' || s.kind === 'conflict') return null;
    setSave({ kind: 'saving' });
    try {
      const body = { ...d, baseUpdatedAt: p.updatedAt };
      const { post: saved } = await api.patch<{ post: Post }>(`/api/blog-admin/posts/${p.id}`, body);
      setPost(saved);
      // Keep what the writer typed since the save started; adopt only what the
      // server derived (slug normalisation, tag dedupe).
      setDraft((current) => (current && JSON.stringify(current) === JSON.stringify(d) ? draftOf(saved) : current));
      setSave({ kind: 'saved', at: new Date() });
      return saved;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'BLOG_EDIT_CONFLICT') {
        setSave({ kind: 'conflict' });
      } else {
        setSave({
          kind: 'error',
          message: err instanceof ApiError ? err.message : 'Could not save. Check your connection.',
          fields: err instanceof ApiError ? err.details : undefined,
        });
      }
      return null;
    }
  }, []);

  // Autosave drafts.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const { post: p, dirty: d } = latest.current;
      if (p && d && p.status === 'DRAFT') void doSave();
    }, AUTOSAVE_MS);
    return () => window.clearInterval(timer);
  }, [doSave]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (latest.current.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // Ctrl/Cmd+S saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (latest.current.dirty) void doSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doSave]);

  async function act(path: string, body?: unknown) {
    if (!post) return;
    setBusy(true);
    setActionError(null);
    try {
      let current: Post | null = post;
      if (dirty) current = await doSave();
      if (!current) return;
      const { post: next } = await api.post<{ post: Post }>(`/api/blog-admin/posts/${current.id}/${path}`, body ?? {});
      setPost(next);
      setDraft(draftOf(next));
      setDialog(null);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function preview() {
    if (!post) return;
    // Opened before the await so the browser does not treat it as a pop-up.
    const tab = window.open('', '_blank');
    try {
      if (dirty) await doSave();
      const { url } = await api.post<{ url: string }>(`/api/blog-admin/posts/${post.id}/preview`);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.location.href = url;
      }
    } catch {
      tab?.close();
      setActionError('Could not make a preview link.');
    }
  }

  async function remove() {
    if (!post) return;
    setBusy(true);
    try {
      await api.del(`/api/blog-admin/posts/${post.id}`);
      navigate(EDITOR_BASE);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not delete the post.');
      setBusy(false);
      setDialog(null);
    }
  }

  if (loadError) {
    return (
      <div className="empty-state">
        <p className="empty-title">{loadError}</p>
        <Link to={EDITOR_BASE}>Back to posts</Link>
      </div>
    );
  }

  if (!post || !draft) {
    return (
      <LoadingRegion label="Loading the post">
        <SkeletonList count={3} lines={4} />
      </LoadingRegion>
    );
  }

  const set = <K extends keyof PostDraft>(key: K, value: PostDraft[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  const fieldError = (name: string) =>
    save.kind === 'error' ? save.fields?.find((f) => f.field === name || f.field.startsWith(`${name}.`))?.message : undefined;
  const live = post.state === 'PUBLISHED' || post.state === 'SCHEDULED';

  return (
    <div className="blog-editor">
      <div className="blog-editor-head">
        <Link to={EDITOR_BASE} className="sub">
          ← Posts
        </Link>
        <div className="blog-editor-status">
          <StatusPill status={post.state}>{STATE_LABEL[post.state]}</StatusPill>
          <SaveIndicator save={save} dirty={dirty} />
        </div>
        <div className="blog-editor-actions">
          <button type="button" onClick={() => void preview()} disabled={busy}>
            Preview
          </button>
          {canEdit && (
            <button type="button" className={live ? 'primary' : ''} onClick={() => void doSave()} disabled={!dirty || save.kind === 'saving'}>
              {live ? 'Update live post' : 'Save draft'}
            </button>
          )}
          {editor && !live && (
            <button type="button" className="primary" onClick={() => void act('publish')} disabled={busy}>
              Publish now
            </button>
          )}
        </div>
      </div>

      {save.kind === 'conflict' && (
        <div className="err">
          Someone else saved this post after you opened it, so your last changes were not saved.{' '}
          <button type="button" className="link" onClick={() => void load()}>
            Load their version
          </button>{' '}
          (copy anything of yours you want to keep first).
        </div>
      )}
      {save.kind === 'error' && <div className="err">{save.message}</div>}
      {actionError && <div className="err">{actionError}</div>}
      {!canEdit && (
        <div className="blog-note">
          This post is {STATE_LABEL[post.state].toLowerCase()}. Writers edit drafts only — ask an editor to unpublish it if it needs changes.
        </div>
      )}
      {live && editor && <div className="blog-note">This post is {post.state === 'SCHEDULED' ? 'scheduled' : 'live'}: saving changes the public page straight away.</div>}

      <div className="blog-editor-grid">
        <div className="blog-editor-main">
          <label htmlFor="postTitle" className="sr-only">
            Title
          </label>
          {/* A textarea so long titles wrap instead of scrolling out of sight; Enter is not a newline. */}
          <textarea
            id="postTitle"
            className="blog-title-input"
            rows={1}
            value={draft.title}
            maxLength={200}
            disabled={!canEdit}
            placeholder="Post title"
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
            onChange={(e) => set('title', e.target.value.replace(/\s*\n+\s*/g, ' '))}
          />
          {fieldError('title') && <p className="field-error">{fieldError('title')}</p>}

          <RichText
            key={bodyKey}
            initialHtml={draft.contentHtml}
            ctaBlocks={me.ctaBlocks}
            editable={canEdit}
            onChange={(html) => set('contentHtml', html)}
          />
          <p className="tiny muted">
            About {Math.max(1, Math.ceil(wordCount(draft.contentHtml) / 230))} min read · {wordCount(draft.contentHtml)} words
          </p>
        </div>

        <aside className="blog-editor-side">
          <PublishPanel
            post={post}
            editor={editor}
            busy={busy}
            onAct={act}
            onSchedule={() => setDialog('schedule')}
            onRevisions={() => setDialog('revisions')}
            onDelete={() => setDialog('delete')}
          />

          <section className="card blog-panel">
            <h3>Details</h3>
            <label htmlFor="postSlug">Address</label>
            <div className="blog-slug">
              <span className="muted">{me.blog.basePath}/</span>
              <input
                id="postSlug"
                value={draft.slug}
                disabled={!canEdit || (wasPublic && draft.slug === post.slug)}
                onChange={(e) => set('slug', e.target.value.toLowerCase())}
                onBlur={() => set('slug', slugify(draft.slug))}
              />
            </div>
            {wasPublic && canEdit && draft.slug === post.slug && (
              <button type="button" className="link tiny" onClick={() => setDialog('slug')}>
                Change the address…
              </button>
            )}
            {wasPublic && draft.slug !== post.slug && (
              <p className="tiny muted">The old address will redirect here (301) once you save.</p>
            )}
            {!wasPublic && canEdit && draft.slug !== slugify(draft.title) && (
              <button type="button" className="link tiny" onClick={() => set('slug', slugify(draft.title))}>
                Make it match the title
              </button>
            )}
            {fieldError('slug') && <p className="field-error">{fieldError('slug')}</p>}

            <label htmlFor="postExcerpt">Excerpt</label>
            <textarea
              id="postExcerpt"
              rows={3}
              maxLength={400}
              value={draft.excerpt}
              disabled={!canEdit}
              placeholder="One or two sentences for the post list and social shares."
              onChange={(e) => set('excerpt', e.target.value)}
            />

            <label htmlFor="postAuthor">Author</label>
            <select id="postAuthor" value={draft.authorId ?? ''} disabled={!canEdit} onChange={(e) => set('authorId', e.target.value || null)}>
              <option value="">No author</option>
              {authors.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>

            <label htmlFor="postCategory">Category</label>
            <select id="postCategory" value={draft.categoryId ?? ''} disabled={!canEdit} onChange={(e) => set('categoryId', e.target.value || null)}>
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <TagInput value={draft.tags} known={tags} disabled={!canEdit} onChange={(v) => set('tags', v)} />

            <label>Cover image</label>
            {draft.cover ? (
              <div className="blog-cover">
                <img src={draft.cover.url.replace(/-1600\.webp$/, '-800.webp')} alt={draft.cover.alt} />
                <input
                  aria-label="Cover alt text"
                  value={draft.cover.alt}
                  maxLength={300}
                  disabled={!canEdit}
                  placeholder="Alt text"
                  onChange={(e) => set('cover', { ...draft.cover!, alt: e.target.value })}
                />
                {canEdit && (
                  <div className="row-actions">
                    <button type="button" className="link" onClick={() => setDialog('cover')}>
                      Replace
                    </button>
                    <button type="button" className="link danger" onClick={() => set('cover', null)}>
                      Remove
                    </button>
                  </div>
                )}
              </div>
            ) : (
              canEdit && (
                <button type="button" onClick={() => setDialog('cover')}>
                  Choose a cover image
                </button>
              )
            )}
          </section>

          <SeoPanel draft={draft} post={post} canEdit={canEdit} set={set} onPickOg={() => setDialog('og')} fieldError={fieldError} />

          <SchemaPanel draft={draft} postId={post.id} canEdit={canEdit} set={set} />

          <FaqPanel faqs={draft.faqs} canEdit={canEdit} onChange={(v) => set('faqs', v)} />
        </aside>
      </div>

      {dialog === 'cover' && (
        <ImageLibrary
          title="Cover image"
          initialAlt={draft.cover?.alt ?? ''}
          onClose={closeDialog}
          onPick={(image, alt) => {
            set('cover', { url: image.url, alt, width: image.width, height: image.height });
            setDialog(null);
          }}
        />
      )}
      {dialog === 'og' && (
        <ImageLibrary
          title="Social share image"
          requireAlt={false}
          onClose={closeDialog}
          onPick={(image) => {
            set('ogImageUrl', image.url);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'schedule' && <ScheduleDialog busy={busy} onClose={closeDialog} onSchedule={(at) => void act('publish', { at })} />}
      {dialog === 'revisions' && (
        <RevisionsDialog
          post={post}
          dirty={dirty}
          canRestore={canEdit}
          onClose={closeDialog}
          onRestored={(p) => {
            setPost(p);
            setDraft(draftOf(p));
            setBodyKey((k) => k + 1);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'slug' && (
        <Modal
          title="Change the address?"
          subtitle="This post has been public at its current address."
          onClose={closeDialog}
          footer={
            <>
              <button type="button" onClick={() => setDialog(null)}>
                Keep it
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  set('slug', `${post.slug}-`);
                  setDialog(null);
                  window.setTimeout(() => document.getElementById('postSlug')?.focus(), 0);
                }}
              >
                Change it
              </button>
            </>
          }
        >
          <p>
            Links and search results pointing at <strong>{me.blog.basePath}/{post.slug}</strong> will be sent to the new address
            automatically (a permanent redirect), but search engines take a while to update. Only change it if the old address is
            wrong or misleading.
          </p>
        </Modal>
      )}
      {dialog === 'delete' && (
        <Modal
          title="Delete this post?"
          subtitle={post.title}
          onClose={closeDialog}
          footer={
            <>
              <button type="button" onClick={() => setDialog(null)}>
                Cancel
              </button>
              <button type="button" className="primary danger-fill" disabled={busy} onClick={() => void remove()}>
                Delete for good
              </button>
            </>
          }
        >
          <p>The post, its revisions and its redirects are removed. This can't be undone. Archiving keeps it instead.</p>
        </Modal>
      )}
    </div>
  );
}

function wordCount(html: string): number {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
  return text.split(/\s+/).filter(Boolean).length;
}

function SaveIndicator({ save, dirty }: { save: SaveState; dirty: boolean }) {
  if (save.kind === 'saving') return <span className="tiny muted">Saving…</span>;
  if (save.kind === 'conflict') return <span className="tiny" style={{ color: 'var(--danger)' }}>Not saved — conflict</span>;
  if (save.kind === 'error') return <span className="tiny" style={{ color: 'var(--danger)' }}>Not saved</span>;
  if (dirty) return <span className="tiny muted">Unsaved changes</span>;
  if (save.kind === 'saved')
    return <span className="tiny muted">Saved {save.at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>;
  return null;
}

function PublishPanel({
  post,
  editor,
  busy,
  onAct,
  onSchedule,
  onRevisions,
  onDelete,
}: {
  post: Post;
  editor: boolean;
  busy: boolean;
  onAct: (path: string, body?: unknown) => Promise<void>;
  onSchedule: () => void;
  onRevisions: () => void;
  onDelete: () => void;
}) {
  return (
    <section className="card blog-panel">
      <h3>Publishing</h3>
      <p className="sub">
        {post.state === 'DRAFT' && 'Draft — only people with blog access can see it.'}
        {post.state === 'SCHEDULED' && <>Goes live {dateTime(post.publishedAt)}.</>}
        {post.state === 'PUBLISHED' && (
          <>
            Live since {dateTime(post.publishedAt)}.{' '}
            <a href={post.url} target="_blank" rel="noopener">
              View
            </a>
          </>
        )}
        {post.state === 'ARCHIVED' && 'Archived — not on the blog. Its address redirects nowhere and returns 404.'}
      </p>

      {editor ? (
        <div className="blog-panel-actions">
          {post.state !== 'PUBLISHED' && (
            <button type="button" onClick={onSchedule} disabled={busy}>
              {post.state === 'SCHEDULED' ? 'Change time…' : 'Schedule…'}
            </button>
          )}
          {(post.state === 'PUBLISHED' || post.state === 'SCHEDULED') && (
            <button type="button" onClick={() => void onAct('unpublish')} disabled={busy}>
              Unpublish
            </button>
          )}
          {post.state === 'PUBLISHED' && (
            <button type="button" onClick={() => void onAct('archive')} disabled={busy}>
              Archive
            </button>
          )}
          {post.state !== 'PUBLISHED' && (
            <button type="button" className="danger" onClick={onDelete} disabled={busy}>
              Delete
            </button>
          )}
        </div>
      ) : (
        post.state === 'DRAFT' && <p className="tiny muted">When it's ready, tell an editor — they publish it.</p>
      )}

      <button type="button" className="link" onClick={onRevisions} style={{ paddingLeft: 0 }}>
        Revision history
      </button>
    </section>
  );
}

/** Advisory checks only: none of these block saving or publishing. */
function SeoPanel({
  draft,
  post,
  canEdit,
  set,
  onPickOg,
  fieldError,
}: {
  draft: PostDraft;
  post: Post;
  canEdit: boolean;
  set: <K extends keyof PostDraft>(key: K, value: PostDraft[K]) => void;
  onPickOg: () => void;
  fieldError: (name: string) => string | undefined;
}) {
  const me = useBlogMe();
  const keyword = draft.focusKeyword;

  const title = draft.seoTitle || draft.title;
  const fullTitle = `${title} | ${me.blog.siteName}`;
  const description = draft.metaDescription || draft.excerpt;
  // What a share card will actually show, once the fallbacks are applied.
  const socialTitle = draft.socialTitle || fullTitle;
  const socialDescription = draft.socialDescription || description;
  const url = `${me.blog.url.replace(/\/$/, '')}/${draft.slug}`;

  // "Warning when missing" — the cover first, then anything pasted into the
  // body. An alt="" is deliberate (decorative) only on an image nobody chose,
  // and in a post every image was chosen, so empty counts as missing here.
  const coverNeedsAlt = !!draft.cover && !draft.cover.alt.trim();
  const bodyImages = draft.contentHtml.match(/<img\b[^>]*>/gi) ?? [];
  const bodyNeedAlt = bodyImages.filter((tag) => !/\salt\s*=\s*"[^"]*\S[^"]*"/i.test(tag)).length;

  const kw = keyword.trim().toLowerCase();
  const firstPara = (draft.contentHtml.match(/<p[^>]*>(.*?)<\/p>/i)?.[1] ?? '').replace(/<[^>]+>/g, '').toLowerCase();
  const checks = kw
    ? [
        { ok: title.toLowerCase().includes(kw), label: 'In the SEO title' },
        { ok: draft.title.toLowerCase().includes(kw), label: 'In the headline' },
        { ok: description.toLowerCase().includes(kw), label: 'In the meta description' },
        { ok: draft.slug.includes(slugify(kw)), label: 'In the address' },
        { ok: firstPara.includes(kw), label: 'In the first paragraph' },
      ]
    : [];

  return (
    <section className="card blog-panel">
      <h3>Search &amp; sharing</h3>

      <div className="blog-serp" aria-label="How it may look in Google">
        <div className="blog-serp-url">{url}</div>
        <div className="blog-serp-title">{truncate(fullTitle, 60)}</div>
        <div className="blog-serp-desc">{description ? truncate(description, 160) : <em className="muted">Add a meta description or excerpt.</em>}</div>
      </div>

      <label htmlFor="seoTitle">
        SEO title <Counter n={fullTitle.length} good={[30, 60]} />
      </label>
      <input id="seoTitle" value={draft.seoTitle} maxLength={120} disabled={!canEdit} placeholder={draft.title} onChange={(e) => set('seoTitle', e.target.value)} />
      <p className="tiny muted">Leave empty to use the headline. "| {me.blog.siteName}" is added.</p>

      <label htmlFor="metaDescription">
        Meta description <Counter n={description.length} good={[120, 160]} />
      </label>
      <textarea
        id="metaDescription"
        rows={3}
        maxLength={320}
        value={draft.metaDescription}
        disabled={!canEdit}
        placeholder={draft.excerpt || 'What a searcher gets from this post, in about 150 characters.'}
        onChange={(e) => set('metaDescription', e.target.value)}
      />

      <label htmlFor="focusKeyword">Focus keyword</label>
      <input
        id="focusKeyword"
        value={keyword}
        maxLength={80}
        disabled={!canEdit}
        placeholder="e.g. pottery class booking"
        onChange={(e) => set('focusKeyword', e.target.value)}
      />
      {checks.length > 0 && (
        <ul className="blog-checks">
          {checks.map((c) => (
            <li key={c.label} className={c.ok ? 'ok' : 'muted'}>
              {c.ok ? '✓' : '○'} {c.label}
            </li>
          ))}
        </ul>
      )}
      <p className="tiny muted">Guidance for whoever edits this next. It is saved with the post and never published.</p>

      {(coverNeedsAlt || bodyNeedAlt > 0) && (
        <ul className="blog-checks">
          {coverNeedsAlt && <li className="warn">! The cover image has no alt text</li>}
          {bodyNeedAlt > 0 && (
            <li className="warn">
              ! {bodyNeedAlt} image{bodyNeedAlt > 1 ? 's' : ''} in the post {bodyNeedAlt > 1 ? 'have' : 'has'} no alt text
            </li>
          )}
        </ul>
      )}

      <label>Social share image</label>
      {draft.ogImageUrl ? (
        <div className="blog-cover">
          <img src={draft.ogImageUrl.replace(/-1600\.webp$/, '-800.webp')} alt="" />
          {canEdit && (
            <button type="button" className="link danger" onClick={() => set('ogImageUrl', null)}>
              Remove
            </button>
          )}
        </div>
      ) : (
        <>
          {canEdit && (
            <button type="button" onClick={onPickOg}>
              Choose an image
            </button>
          )}
          <p className="tiny muted">Without one, the cover image is used.</p>
        </>
      )}

      <label htmlFor="socialTitle">
        Share title <Counter n={socialTitle.length} good={[30, 70]} />
      </label>
      <input
        id="socialTitle"
        value={draft.socialTitle}
        maxLength={120}
        disabled={!canEdit}
        placeholder={fullTitle}
        onChange={(e) => set('socialTitle', e.target.value)}
      />

      <label htmlFor="socialDescription">
        Share description <Counter n={socialDescription.length} good={[60, 200]} />
      </label>
      <textarea
        id="socialDescription"
        rows={2}
        maxLength={320}
        value={draft.socialDescription}
        disabled={!canEdit}
        placeholder={description || 'Shown under the title on Facebook, LinkedIn and X.'}
        onChange={(e) => set('socialDescription', e.target.value)}
      />
      <p className="tiny muted">Used for Open Graph and X. Leave both empty to reuse the search title and description.</p>

      <details className="blog-advanced">
        <summary className="sub">Advanced</summary>
        <label htmlFor="canonicalUrl">Canonical address</label>
        <input
          id="canonicalUrl"
          value={draft.canonicalUrl ?? ''}
          disabled={!canEdit}
          placeholder="Only if this post first appeared elsewhere"
          onChange={(e) => set('canonicalUrl', e.target.value.trim() || null)}
        />
        {fieldError('canonicalUrl') && <p className="field-error">{fieldError('canonicalUrl')}</p>}
        <label className="blog-check">
          <input type="checkbox" checked={draft.noindex} disabled={!canEdit} onChange={(e) => set('noindex', e.target.checked)} />
          Hide from search engines (noindex)
        </label>
        <label className="blog-check">
          <input type="checkbox" checked={draft.nofollow} disabled={!canEdit} onChange={(e) => set('nofollow', e.target.checked)} />
          Don't follow the links on this page (nofollow)
        </label>
        <p className="tiny muted">Robots: {draft.noindex ? 'noindex' : 'index'}, {draft.nofollow ? 'nofollow' : 'follow'}</p>
      </details>
    </section>
  );
}

/* ---------------------------------------------------------------------------
   Custom JSON-LD
   --------------------------------------------------------------------------- */

/**
 * The same rules core/schema.ts applies on the server, run here for instant
 * feedback. The server stays the authority — this only saves a round trip
 * between typing a comma wrong and being told about it.
 */
function readSchema(raw: string): { types: string[]; error: string | null } {
  const text = raw.trim();
  if (!text) return { types: [], error: null };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return { types: [], error: (err as Error).message };
  }
  const list =
    value && typeof value === 'object' && !Array.isArray(value) && Array.isArray((value as Record<string, unknown>)['@graph'])
      ? ((value as Record<string, unknown>)['@graph'] as unknown[])
      : Array.isArray(value)
        ? value
        : [value];

  const types: string[] = [];
  for (const [i, entry] of list.entries()) {
    const at = list.length > 1 ? ` (block ${i + 1})` : '';
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { types: [], error: `Every block must be a JSON object${at}.` };
    }
    const type = (entry as Record<string, unknown>)['@type'];
    const name = typeof type === 'string' ? type : Array.isArray(type) ? type.find((t) => typeof t === 'string') : null;
    if (!name) return { types: [], error: `Every block needs an "@type"${at}.` };
    types.push(String(name));
  }
  return { types, error: null };
}

/** Starting points, not finished markup: every one needs the author's facts. */
const SCHEMA_TEMPLATES: { label: string; build: (d: PostDraft, site: string) => unknown }[] = [
  {
    label: 'BlogPosting',
    build: (d) => ({ '@type': 'BlogPosting', headline: d.seoTitle || d.title, description: d.metaDescription || d.excerpt }),
  },
  {
    label: 'Article',
    build: (d) => ({ '@type': 'Article', headline: d.seoTitle || d.title, description: d.metaDescription || d.excerpt }),
  },
  { label: 'WebPage', build: (d) => ({ '@type': 'WebPage', name: d.title, description: d.metaDescription || d.excerpt }) },
  {
    label: 'FAQPage',
    build: () => ({
      '@type': 'FAQPage',
      mainEntity: [{ '@type': 'Question', name: 'A question', acceptedAnswer: { '@type': 'Answer', text: 'The answer.' } }],
    }),
  },
  {
    label: 'HowTo',
    build: (d) => ({
      '@type': 'HowTo',
      name: d.title,
      step: [{ '@type': 'HowToStep', name: 'First step', text: 'What to do.' }],
    }),
  },
  {
    label: 'BreadcrumbList',
    build: (d, site) => ({
      '@type': 'BreadcrumbList',
      itemListElement: [{ '@type': 'ListItem', position: 1, name: d.title, item: site }],
    }),
  },
  { label: 'Organization', build: (_d, site) => ({ '@type': 'Organization', name: 'Your organisation', url: site }) },
  { label: 'Person', build: () => ({ '@type': 'Person', name: 'Their name', jobTitle: 'Their role' }) },
];

function SchemaPanel({
  draft,
  postId,
  canEdit,
  set,
}: {
  draft: PostDraft;
  postId: string;
  canEdit: boolean;
  set: <K extends keyof PostDraft>(key: K, value: PostDraft[K]) => void;
}) {
  const me = useBlogMe();
  const { types, error } = readSchema(draft.schemaJson);
  const [generated, setGenerated] = useState<unknown[] | null>(null);
  const [showing, setShowing] = useState(false);

  function append(build: (d: PostDraft, site: string) => unknown) {
    const block = build(draft, me.blog.url);
    const current = readSchema(draft.schemaJson);
    // Added to what is there, not over it — losing a block to a dropdown
    // would be the worst thing this control could do.
    if (!draft.schemaJson.trim() || current.error) {
      set('schemaJson', JSON.stringify(block, null, 2));
      return;
    }
    const value = JSON.parse(draft.schemaJson) as unknown;
    const list = Array.isArray(value) ? value : [value];
    set('schemaJson', JSON.stringify([...list, block], null, 2));
  }

  async function showGenerated() {
    setShowing(true);
    if (generated) return;
    try {
      const res = await api.get<{ generated: unknown[] }>(`/api/blog-admin/posts/${postId}/schema`);
      setGenerated(res.generated);
    } catch {
      setGenerated([]);
    }
  }

  return (
    <section className="card blog-side">
      <h3>Structured data</h3>
      <p className="tiny muted">
        The blog already writes BlogPosting, BreadcrumbList{draft.faqs.length ? ' and FAQPage' : ''} from this post.
        Add your own only for something it cannot know.
      </p>

      <button type="button" className="link" onClick={() => (showing ? setShowing(false) : void showGenerated())}>
        {showing ? 'Hide what the blog writes' : 'Show what the blog writes'}
      </button>
      {showing && (
        <pre className="blog-code-view">{generated ? JSON.stringify(generated, null, 2) : 'Loading…'}</pre>
      )}

      <label className="blog-check">
        <input
          type="radio"
          name="schemaMode"
          checked={draft.schemaMode === 'EXTEND'}
          disabled={!canEdit}
          onChange={() => set('schemaMode', 'EXTEND')}
        />
        Add to it
      </label>
      <label className="blog-check">
        <input
          type="radio"
          name="schemaMode"
          checked={draft.schemaMode === 'REPLACE'}
          disabled={!canEdit}
          onChange={() => set('schemaMode', 'REPLACE')}
        />
        Replace it
      </label>
      <p className="tiny muted">
        {draft.schemaMode === 'EXTEND'
          ? 'A block of a type the blog already writes takes its place, so the page never carries two.'
          : 'Only your blocks go on the page. Nothing is generated.'}
      </p>

      {canEdit && (
        <div className="blog-templates">
          <span className="tiny muted">Start from:</span>
          {SCHEMA_TEMPLATES.map((t) => (
            <button key={t.label} type="button" className="link tiny" onClick={() => append(t.build)}>
              {t.label}
            </button>
          ))}
        </div>
      )}

      <textarea
        className="blog-code"
        rows={12}
        spellCheck={false}
        value={draft.schemaJson}
        disabled={!canEdit}
        placeholder="Leave empty for the automatic schema only"
        onChange={(e) => set('schemaJson', e.target.value)}
      />

      {error ? (
        <p className="tiny bad">
          {/* JSON.parse's message has no full stop of its own. */}
          Not valid JSON: {error.replace(/\.?$/, '.')} This post cannot be published until it is fixed.
        </p>
      ) : types.length ? (
        <p className="tiny ok">Valid. {types.length === 1 ? '1 block' : `${types.length} blocks`}: {types.join(', ')}.</p>
      ) : null}
    </section>
  );
}

function Counter({ n, good }: { n: number; good: [number, number] }) {
  const tone = n === 0 ? 'muted' : n < good[0] ? 'warn' : n > good[1] ? 'bad' : 'ok';
  return <span className={`blog-counter ${tone}`}>{n}</span>;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function TagInput({ value, known, disabled, onChange }: { value: string[]; known: BlogTag[]; disabled: boolean; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  function add(raw: string) {
    const name = raw.trim().replace(/,$/, '').trim();
    if (!name || value.some((t) => slugify(t) === slugify(name)) || value.length >= 15) return;
    onChange([...value, name.slice(0, 40)]);
    setText('');
  }
  return (
    <>
      <label htmlFor="postTags">Tags</label>
      <div className="blog-tags">
        {value.map((t) => (
          <span key={t} className="chip on">
            {t}
            {!disabled && (
              <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}>
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      {!disabled && (
        <input
          id="postTags"
          list="blogTagList"
          value={text}
          placeholder="Add a tag and press Enter"
          onChange={(e) => (e.target.value.endsWith(',') ? add(e.target.value) : setText(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add(text);
            }
          }}
          onBlur={() => text && add(text)}
        />
      )}
      <datalist id="blogTagList">
        {known.map((t) => (
          <option key={t.id} value={t.name} />
        ))}
      </datalist>
    </>
  );
}

function FaqPanel({ faqs, canEdit, onChange }: { faqs: { q: string; a: string }[]; canEdit: boolean; onChange: (v: { q: string; a: string }[]) => void }) {
  const update = (i: number, key: 'q' | 'a', v: string) => onChange(faqs.map((f, j) => (j === i ? { ...f, [key]: v } : f)));
  return (
    <section className="card blog-panel">
      <h3>FAQ</h3>
      <p className="tiny muted">Shown at the end of the post and marked up for Google. Use real questions people search for.</p>
      {faqs.map((f, i) => (
        <div key={i} className="blog-faq-item">
          <input aria-label={`Question ${i + 1}`} value={f.q} maxLength={300} disabled={!canEdit} placeholder="Question" onChange={(e) => update(i, 'q', e.target.value)} />
          <textarea aria-label={`Answer ${i + 1}`} rows={3} value={f.a} maxLength={2000} disabled={!canEdit} placeholder="Answer" onChange={(e) => update(i, 'a', e.target.value)} />
          {canEdit && (
            <button type="button" className="link danger" onClick={() => onChange(faqs.filter((_, j) => j !== i))}>
              Remove
            </button>
          )}
        </div>
      ))}
      {canEdit && faqs.length < 20 && (
        <button type="button" onClick={() => onChange([...faqs, { q: '', a: '' }])}>
          Add a question
        </button>
      )}
      {faqs.some((f) => !f.q.trim() || !f.a.trim()) && <p className="tiny" style={{ color: 'var(--warn)' }}>Every question needs an answer before it will save.</p>}
    </section>
  );
}

function ScheduleDialog({ busy, onClose, onSchedule }: { busy: boolean; onClose: () => void; onSchedule: (iso: string) => void }) {
  const [local, setLocal] = useState(() => {
    const d = new Date(Date.now() + 24 * 3600_000);
    d.setMinutes(0, 0, 0);
    d.setHours(9);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  });
  const when = local ? new Date(local) : null;
  const valid = !!when && !Number.isNaN(when.getTime()) && when.getTime() > Date.now();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <Modal
      title="Schedule"
      subtitle="The post goes live by itself at this time."
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={!valid || busy} onClick={() => when && onSchedule(when.toISOString())}>
            Schedule
          </button>
        </>
      }
    >
      <label htmlFor="scheduleAt">Publish at ({zone})</label>
      <input id="scheduleAt" type="datetime-local" value={local} onChange={(e) => setLocal(e.target.value)} />
      {!valid && local && <p className="field-error">Pick a time in the future.</p>}
    </Modal>
  );
}

function RevisionsDialog({
  post,
  dirty,
  canRestore,
  onClose,
  onRestored,
}: {
  post: Post;
  dirty: boolean;
  canRestore: boolean;
  onClose: () => void;
  onRestored: (p: Post) => void;
}) {
  const [items, setItems] = useState<Revision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ items: Revision[] }>(`/api/blog-admin/posts/${post.id}/revisions`)
      .then((r) => setItems(r.items))
      .catch(() => setError('Could not load the history.'));
  }, [post.id]);

  async function restore(rev: Revision) {
    setBusy(true);
    setError(null);
    try {
      const { post: p } = await api.post<{ post: Post }>(`/api/blog-admin/posts/${post.id}/revisions/${rev.id}/restore`, {
        baseUpdatedAt: post.updatedAt,
      });
      onRestored(p);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not restore it.');
      setBusy(false);
    }
  }

  return (
    <Modal title="Revision history" subtitle="The last 20 saves of the title and body. Saves within 10 minutes are grouped." onClose={onClose} size="wide">
      {dirty && canRestore && <div className="blog-note">You have unsaved changes. Restoring replaces them.</div>}
      {error && <div className="err">{error}</div>}
      {!items ? (
        <p className="sub">Loading…</p>
      ) : items.length === 0 ? (
        <p className="sub">No saved versions yet.</p>
      ) : (
        <ul className="list">
          {items.map((rev, i) => (
            <li key={rev.id} className="blog-rev">
              <div>
                <strong>{rev.title}</strong>
                <div className="tiny muted">
                  {dateTime(rev.createdAt)} · {rev.savedByEmail}
                  {i === 0 && ' · current'}
                </div>
              </div>
              {canRestore && i > 0 && (
                <button type="button" className="sm" disabled={busy} onClick={() => void restore(rev)}>
                  Restore
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
