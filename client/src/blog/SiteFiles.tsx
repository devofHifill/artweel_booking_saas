import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, Icon, LoadingRegion, Modal, PageHead, SkeletonList } from './host';
import { useBlogMe } from './BlogApp';

/**
 * BookAIHub's own: robots.txt, llms.txt and the sitemap's exclusion list.
 *
 * NOT part of the portable blog. Every platform has its own crawl rules, and
 * a blog mounted on a site that manages them elsewhere must not bring a second
 * editor for them. It plugs into BlogApp through `extras` and is not carried
 * by the fdg-blog skill.
 */

type Severity = 'error' | 'warning';

type Problem = { line: number; text: string; message: string; severity: Severity };

type Revision = { id: string; savedByEmail: string; createdAt: string; content: string };

type SiteFile = {
  key: 'ROBOTS' | 'LLMS' | 'SITEMAP_EXCLUSIONS';
  content: string;
  isDefault: boolean;
  updatedAt: string | null;
  updatedByEmail: string | null;
  problems?: Problem[];
  blocksEverything?: boolean;
  revisions: Revision[];
};

const PATH: Record<SiteFile['key'], string> = {
  ROBOTS: 'robots',
  LLMS: 'llms',
  SITEMAP_EXCLUSIONS: 'sitemap-exclusions',
};

function when(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function FileEditor({
  fileKey,
  title,
  lede,
  publicPath,
  rows = 22,
}: {
  fileKey: SiteFile['key'];
  title: string;
  lede: string;
  publicPath: string | null;
  rows?: number;
}) {
  const me = useBlogMe();
  const site = me.blog.url.replace(/\/blog\/?$/, '').replace(/\/$/, '');

  const [file, setFile] = useState<SiteFile | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);

  const load = useCallback(() => {
    api
      .get<{ file: SiteFile }>(`/api/site-files/${PATH[fileKey]}`)
      .then((r) => {
        setFile(r.file);
        setText(r.file.content);
      })
      .catch(() => setError('Could not load this file.'));
  }, [fileKey]);

  useEffect(load, [load]);

  const dirty = !!file && text !== file.content;

  async function save(confirmBlocksEverything = false) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await api.put<{ file: SiteFile }>(`/api/site-files/${PATH[fileKey]}`, {
        content: text,
        ...(confirmBlocksEverything ? { confirmBlocksEverything } : {}),
      });
      setFile(r.file);
      setText(r.file.content);
      setConfirmBlock(false);
      setNote('Saved. It is live now.');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ROBOTS_BLOCKS_EVERYTHING') setConfirmBlock(true);
      else if (err instanceof ApiError && err.details?.length) setError(err.details.map((d) => d.message).join(' '));
      else setError(err instanceof ApiError ? err.message : 'Could not save.');
    }
    setBusy(false);
  }

  async function act(path: string, confirmText: string) {
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await api.post<{ file: SiteFile }>(path);
      setFile(r.file);
      setText(r.file.content);
      setHistory(false);
      setNote('Done. It is live now.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That did not work.');
    }
    setBusy(false);
  }

  if (!file) {
    return (
      <LoadingRegion label={`Loading ${title}`}>
        <SkeletonList count={1} lines={6} />
      </LoadingRegion>
    );
  }

  const problems = file.problems ?? [];
  const errors = problems.filter((p) => p.severity === 'error');
  const revisions = file.revisions ?? [];

  return (
    <>
      <PageHead
        title={title}
        lede={lede}
        actions={
          <>
            {publicPath && (
              <a className="btn" href={`${site}${publicPath}`} target="_blank" rel="noopener">
                <Icon name="external" />
                View
              </a>
            )}
            {revisions.length > 0 && (
              <button type="button" onClick={() => setHistory(true)}>
                History
              </button>
            )}
            {!file.isDefault && (
              <button
                type="button"
                className="link danger"
                disabled={busy}
                onClick={() =>
                  void act(
                    `/api/site-files/${PATH[fileKey]}/reset`,
                    'Put the built-in version back? This throws away your edits and their history.',
                  )
                }
              >
                Restore default
              </button>
            )}
          </>
        }
      />

      <p className="tiny muted">
        {file.isDefault
          ? 'Nobody has edited this. The built-in version is being served.'
          : `Last saved ${when(file.updatedAt)} by ${file.updatedByEmail}.`}
      </p>

      {file.blocksEverything && (
        <div className="err">
          This tells every crawler to stay off the whole site. Nothing here will be indexed while it says that.
        </div>
      )}

      {problems.length > 0 && (
        <ul className="site-problems">
          {problems.map((p, i) => (
            <li key={i} className={p.severity === 'error' ? 'bad' : 'warn'}>
              {p.severity === 'error' ? '✕' : '!'} {p.line ? `Line ${p.line}: ` : ''}
              {p.message}
            </li>
          ))}
        </ul>
      )}

      <textarea
        className="site-code"
        rows={rows}
        spellCheck={false}
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
      />

      {error && <div className="err">{error}</div>}
      {note && !dirty && <p className="tiny ok">{note}</p>}

      <div className="row-actions">
        <button type="button" className="primary" disabled={busy || !dirty} onClick={() => void save()}>
          {dirty ? 'Save and publish' : 'Saved'}
        </button>
        {dirty && (
          <button type="button" className="link" disabled={busy} onClick={() => setText(file.content)}>
            Discard changes
          </button>
        )}
        {errors.length > 0 && <span className="tiny bad">Fix the errors above before saving.</span>}
      </div>

      {confirmBlock && (
        <Modal
          title="This hides the whole site"
          onClose={() => setConfirmBlock(false)}
          footer={
            <>
              <button type="button" onClick={() => setConfirmBlock(false)}>
                Cancel
              </button>
              <button type="button" className="primary danger" disabled={busy} onClick={() => void save(true)}>
                Yes, block everything
              </button>
            </>
          }
        >
          <p>
            This robots.txt says <code>Disallow: /</code> for every crawler. Search engines will drop the site from
            their results, and it can take weeks to come back after you undo it.
          </p>
          <p>Save it only if that is what you meant.</p>
        </Modal>
      )}

      {history && (
        <Modal title={`${title} history`} onClose={() => setHistory(false)} size="wide">
          {revisions.length === 0 ? (
            <p className="muted">No earlier versions yet.</p>
          ) : (
            <ul className="site-revisions">
              {revisions.map((r) => (
                <li key={r.id}>
                  {/*
                    The date is when this version was REPLACED, not when it was
                    written: the row is kept at the moment something takes its
                    place. Labelled that way, or it reads as the wrong version.
                  */}
                  <div>
                    <strong>Replaced {when(r.createdAt)}</strong>
                    <span className="tiny muted"> — version by {r.savedByEmail}</span>
                  </div>
                  <button
                    type="button"
                    className="link"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        `/api/site-files/${PATH[fileKey]}/revisions/${r.id}/restore`,
                        'Put this version back? The current one is kept in the history.',
                      )
                    }
                  >
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}
    </>
  );
}

export function RobotsFile() {
  return (
    <FileEditor
      fileKey="ROBOTS"
      title="robots.txt"
      lede="What crawlers may and may not fetch. Saved here, it is live immediately — no deploy."
      publicPath="/robots.txt"
    />
  );
}

export function LlmsFile() {
  return (
    <FileEditor
      fileKey="LLMS"
      title="llms.txt"
      lede="A Markdown map of the site for language models. A proposed convention: nothing guarantees any tool reads it. Until you save, the version below is generated from the live site and stays current on its own."
      publicPath="/llms.txt"
      rows={26}
    />
  );
}

export function SitemapSettings() {
  const me = useBlogMe();
  const site = me.blog.url.replace(/\/blog\/?$/, '').replace(/\/$/, '');
  return (
    <>
      <div className="card">
        <h3>How the sitemap is built</h3>
        <p>
          <code>/sitemap.xml</code> is generated when it is asked for, from the live site: every marketing page, plus
          every published, indexable post, category and author page. Publishing or unpublishing a post changes it at
          once, so there is nothing to regenerate and no stale copy to clear.
        </p>
        <p className="tiny muted">
          A page carries <code>lastmod</code> only when it has a real date — posts, and the dated guides. Landing pages
          are not dated, and inventing one would tell crawlers the whole site changed on every release.
        </p>
        <p>
          <a className="btn" href={`${site}/sitemap.xml`} target="_blank" rel="noopener">
            <Icon name="external" />
            View the sitemap
          </a>
        </p>
      </div>
      <FileEditor
        fileKey="SITEMAP_EXCLUSIONS"
        title="Leave pages out"
        lede="One path per line. A path listed here is left out of the sitemap. It does NOT hide the page from search — use noindex on the page, or robots.txt, for that."
        publicPath={null}
        rows={12}
      />
    </>
  );
}
