import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, Icon, LoadingRegion, Modal, PageHead, SkeletonList } from './host';
import { useBlogMe } from './BlogApp';

/**
 * BookAIHub's own: the tracking and verification settings (§5).
 *
 * NOT part of the portable blog, for the same reason as SiteFiles.tsx: these
 * tags belong to the whole site, and a blog mounted on a platform that
 * manages its own analytics must not bring a second screen for them. It plugs
 * into BlogApp through `extras`.
 *
 * The custom code boxes are a platform admin's, not an editor's — they put
 * script on every public page. The server decides that; `canEditCode` is what
 * it says, and this screen shows the boxes read-only rather than hiding them,
 * so an editor can see what is running and ask for a change.
 */

type Severity = 'error' | 'warning';
type Problem = { line: number; text: string; message: string; severity: Severity };

type Settings = {
  ga4Id: string;
  ga4Enabled: boolean;
  ga4ViaGtm: boolean;
  gtmId: string;
  gtmEnabled: boolean;
  gscTag: string;
  gscEnabled: boolean;
  consent: 'OFF' | 'REQUIRED';
  headHtml: string;
  bodyStartHtml: string;
  bodyEndHtml: string;
  extraDomains: string[];
};

type Revision = { id: string; savedByEmail: string; createdAt: string; settings: Settings };

type State = {
  settings: Settings;
  isDefault: boolean;
  updatedAt: string | null;
  updatedByEmail: string | null;
  problems: Problem[];
  countsTwice: boolean;
  canEditCode: boolean;
  revisions: Revision[];
};

type Confirm = { countsTwice?: boolean; verification?: boolean };

const when = (iso: string | null): string =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—';

/** One line describing a saved version, for the history list. */
function summary(s: Settings): string {
  const bits = [
    s.ga4Enabled ? (s.ga4ViaGtm ? 'GA4 via Tag Manager' : `GA4 ${s.ga4Id}`) : 'GA4 off',
    s.gtmEnabled ? `Tag Manager ${s.gtmId}` : 'Tag Manager off',
    s.gscEnabled && s.gscTag ? 'verified' : 'not verified',
  ];
  if (s.consent === 'REQUIRED') bits.push('asks for consent');
  const code = s.headHtml.length + s.bodyStartHtml.length + s.bodyEndHtml.length;
  if (code) bits.push(`${code} bytes of custom code`);
  return bits.join(' · ');
}

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`switch${on ? ' on' : ''}`}
      onClick={() => onChange(!on)}
    >
      <span className="switch-knob" />
    </button>
  );
}

export function Tracking() {
  const me = useBlogMe();
  const site = me.blog.url.replace(/\/blog\/?$/, '').replace(/\/$/, '');

  const [state, setState] = useState<State | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [live, setLive] = useState<{ problems: Problem[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const [confirm, setConfirm] = useState<{ code: string; run: (c: Confirm) => void } | null>(null);

  const load = useCallback(() => {
    api
      .get<State>('/api/site-tracking')
      .then((r) => {
        setState(r);
        setForm(r.settings);
        setLive(null);
      })
      .catch(() => setError('Could not load these settings.'));
  }, []);

  useEffect(load, [load]);

  /*
    Validation comes from the server, debounced, rather than from a copy of
    the rules here. There are a dozen of them and they decide what is allowed
    to reach a page; two implementations would have drifted by the second
    change.
  */
  const timer = useRef<number | null>(null);
  useEffect(() => {
    if (!form || !state) return;
    if (JSON.stringify(form) === JSON.stringify(state.settings)) {
      setLive(null);
      return;
    }
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api
        .post<{ problems: Problem[] }>('/api/site-tracking/check', form)
        .then((r) => setLive({ problems: r.problems }))
        .catch(() => setLive(null));
    }, 400);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [form, state]);

  if (!state || !form) {
    return (
      <LoadingRegion label="Loading the tracking settings">
        <SkeletonList count={1} lines={8} />
      </LoadingRegion>
    );
  }

  const set = (patch: Partial<Settings>) => setForm({ ...form, ...patch });
  const dirty = JSON.stringify(form) !== JSON.stringify(state.settings);
  const problems = live?.problems ?? state.problems;
  const errors = problems.filter((p) => p.severity === 'error');

  function apply(r: State, said: string) {
    setState(r);
    setForm(r.settings);
    setLive(null);
    setConfirm(null);
    setNote(said);
  }

  function failed(err: unknown, run: (c: Confirm) => void) {
    if (err instanceof ApiError && (err.code === 'TRACKING_COUNTS_TWICE' || err.code === 'TRACKING_DROPS_VERIFICATION')) {
      setConfirm({ code: err.code, run });
      return;
    }
    if (err instanceof ApiError && err.details?.length) setError(err.details.map((d) => d.message).join(' '));
    else setError(err instanceof ApiError ? err.message : 'That did not work.');
  }

  async function save(c: Confirm = {}) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      apply(await api.put<State>('/api/site-tracking', { settings: form, confirm: c }), 'Saved. Live on the site now.');
    } catch (err) {
      failed(err, (next) => void save(next));
    }
    setBusy(false);
  }

  async function post(path: string, c: Confirm = {}, ask?: string) {
    if (ask && !window.confirm(ask)) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      apply(await api.post<State>(`/api/site-tracking${path}`, { confirm: c }), 'Done. Live on the site now.');
      setHistory(false);
    } catch (err) {
      failed(err, (next) => void post(path, next));
    }
    setBusy(false);
  }

  return (
    <>
      <PageHead
        title="Tracking and verification"
        lede="Analytics and ownership tags for the public site. Saved here they are live within a minute, with no deploy."
        actions={
          <>
            {state.revisions.length > 0 && (
              <button type="button" onClick={() => setHistory(true)}>
                History
              </button>
            )}
            {!state.isDefault && (
              <button
                type="button"
                className="link danger"
                disabled={busy}
                onClick={() =>
                  void post(
                    '/reset',
                    {},
                    'Put the built-in settings back? That is the Search Console tag and nothing else, and it throws away the history.',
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
        {state.isDefault
          ? 'Nobody has edited these. The built-in settings are being served.'
          : `Last saved ${when(state.updatedAt)} by ${state.updatedByEmail}.`}{' '}
        Tags load on the public site only — never in this dashboard, and never in a draft preview.
      </p>

      {problems.length > 0 && (
        <ul className="site-problems">
          {problems.map((p, i) => (
            <li key={i} className={p.severity === 'error' ? 'bad' : 'warn'}>
              {p.severity === 'error' ? '✕' : '!'} {p.message}
            </li>
          ))}
        </ul>
      )}

      <div className="card">
        <div className="check">
          <Switch on={form.ga4Enabled} label="Google Analytics 4" onChange={(v) => set({ ga4Enabled: v })} />
          <span>
            <strong>Google Analytics 4</strong>
          </span>
        </div>
        <div className="fields">
          <label>
            Measurement ID
            <input
              value={form.ga4Id}
              placeholder="G-AB12CD34EF"
              spellCheck={false}
              onChange={(e) => set({ ga4Id: e.target.value })}
            />
          </label>
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={form.ga4ViaGtm}
            onChange={(e) => set({ ga4ViaGtm: e.target.checked })}
          />
          <span>
            This property is already set up as a tag inside Tag Manager
            <span className="tiny muted">
              Then it is not loaded again here, which is what stops every visit being counted twice.
            </span>
          </span>
        </label>
      </div>

      <div className="card">
        <div className="check">
          <Switch on={form.gtmEnabled} label="Google Tag Manager" onChange={(v) => set({ gtmEnabled: v })} />
          <span>
            <strong>Google Tag Manager</strong>
          </span>
        </div>
        <div className="fields">
          <label>
            Container ID
            <input
              value={form.gtmId}
              placeholder="GTM-AB12CD3"
              spellCheck={false}
              onChange={(e) => set({ gtmId: e.target.value })}
            />
          </label>
        </div>
      </div>

      <div className="card">
        <div className="check">
          <Switch on={form.gscEnabled} label="Search Console verification" onChange={(v) => set({ gscEnabled: v })} />
          <span>
            <strong>Search Console verification</strong>
          </span>
        </div>
        <div className="fields">
          <label>
            Verification token
            <input
              value={form.gscTag}
              spellCheck={false}
              onChange={(e) => set({ gscTag: e.target.value })}
            />
          </label>
        </div>
        <p className="tiny muted">
          Paste the whole <code>&lt;meta&gt;</code> tag if that is what you have — the token is taken out of it. This
          is the tag the site already serves: changing or switching it off un-verifies the property, and Search
          Console will notice days later, not now.
        </p>
      </div>

      <div className="card">
        <h3>Cookie consent</h3>
        <label className="check-row">
          <input
            type="radio"
            name="consent"
            checked={form.consent === 'OFF'}
            onChange={() => set({ consent: 'OFF' })}
          />
          <span>
            Load tracking for everyone
            <span className="tiny muted">What a US-only site normally does.</span>
          </span>
        </label>
        <label className="check-row">
          <input
            type="radio"
            name="consent"
            checked={form.consent === 'REQUIRED'}
            onChange={() => set({ consent: 'REQUIRED' })}
          />
          <span>
            Ask first, and load nothing until they accept
            <span className="tiny muted">
              A small banner appears on public pages. Nothing is requested from Google before someone accepts, and a
              browser sending Global Privacy Control is never asked and never tracked.
            </span>
          </span>
        </label>
        <p className="tiny muted">
          The site's own page counter is not affected either way: it sets no cookie and identifies nobody, which is
          why this site had no banner until analytics arrived. Custom code below is not held back either — it is
          opaque HTML, so it cannot be paused and resumed, and only the switches above wait for an answer.
        </p>
      </div>

      <div className="card">
        <h3>Custom code</h3>
        {state.canEditCode ? (
          <p className="tiny muted">
            Added to every public page exactly as typed. Nothing here is checked for you beyond obvious mistakes — a
            broken tag can break the page.
          </p>
        ) : (
          <div className="err">
            Only a platform administrator can change the custom code. It runs script on every public page, which is a
            larger thing than a measurement ID. Below is what is running now.
          </div>
        )}
        {(
            [
              ['headHtml', 'In <head>'],
              ['bodyStartHtml', 'After <body> opens'],
              ['bodyEndHtml', 'Before </body>'],
            ] as const
          ).map(([key, label]) => (
          <div className="fields" key={key}>
            <label className="field-wide">
              {label}
              <textarea
                className="site-code"
                rows={4}
                spellCheck={false}
                disabled={!state.canEditCode || busy}
                value={form[key]}
                onChange={(e) => set({ [key]: e.target.value } as Partial<Settings>)}
              />
            </label>
          </div>
        ))}
        <div className="fields">
          <label className="field-wide">
            Domains this code may load from, one per line
            <textarea
              className="site-code"
              rows={3}
              spellCheck={false}
              disabled={!state.canEditCode || busy}
              value={form.extraDomains.join('\n')}
              onChange={(e) =>
                set({ extraDomains: e.target.value.split('\n').map((d) => d.trim()).filter(Boolean) })
              }
            />
          </label>
        </div>
        <p className="tiny muted">
          The site sends a security policy that blocks scripts from anywhere it does not know. A snippet pointing at
          another domain does nothing until that domain is listed here — silently, in the browser console only.
          Google's own domains come with the switches above, but a Tag Manager container that loads somebody else's
          tag needs that domain here too.
        </p>
      </div>

      {error && <div className="err">{error}</div>}
      {note && !dirty && <p className="tiny ok">{note}</p>}

      <div className="row-actions">
        <button type="button" className="primary" disabled={busy || !dirty || errors.length > 0} onClick={() => void save()}>
          {dirty ? 'Save and publish' : 'Saved'}
        </button>
        {dirty && (
          <button type="button" className="link" disabled={busy} onClick={() => setForm(state.settings)}>
            Discard changes
          </button>
        )}
        <a className="btn" href={site} target="_blank" rel="noopener">
          <Icon name="external" />
          View the site
        </a>
        {errors.length > 0 && <span className="tiny bad">Fix the errors above before saving.</span>}
      </div>

      {confirm && (
        <Modal
          title={confirm.code === 'TRACKING_COUNTS_TWICE' ? 'This may count every visit twice' : 'This un-verifies the site'}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <button type="button" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary danger"
                disabled={busy}
                onClick={() =>
                  confirm.run(
                    confirm.code === 'TRACKING_COUNTS_TWICE' ? { countsTwice: true } : { verification: true },
                  )
                }
              >
                {confirm.code === 'TRACKING_COUNTS_TWICE' ? 'Yes, load both' : 'Yes, stop serving it'}
              </button>
            </>
          }
        >
          {confirm.code === 'TRACKING_COUNTS_TWICE' ? (
            <>
              <p>
                GA4 would load directly <em>and</em> Tag Manager would load. If that container also holds a GA4 tag
                for this property, every page view is sent twice and the reports are wrong by a factor of two.
              </p>
              <p>
                If GA4 lives inside the container, cancel and tick{' '}
                <strong>This property is already set up as a tag inside Tag Manager</strong> instead.
              </p>
            </>
          ) : (
            <>
              <p>
                The site is serving a Search Console verification tag now. Saving this stops serving it, and Search
                Console re-checks on its own schedule — so the property is un-verified days later, not today.
              </p>
              <p>Save it only if you have verified ownership another way.</p>
            </>
          )}
        </Modal>
      )}

      {history && (
        <Modal title="Tracking history" onClose={() => setHistory(false)} size="wide">
          {state.revisions.length === 0 ? (
            <p className="muted">No earlier versions yet.</p>
          ) : (
            <ul className="site-revisions">
              {state.revisions.map((r) => (
                <li key={r.id}>
                  {/*
                    The date is when this version was REPLACED, not when it
                    was written: a row is kept at the moment something takes
                    its place.
                  */}
                  <div>
                    <strong>Replaced {when(r.createdAt)}</strong>
                    <span className="tiny muted"> — version by {r.savedByEmail}</span>
                    <p className="tiny muted">{summary(r.settings)}</p>
                  </div>
                  <button
                    type="button"
                    className="link"
                    disabled={busy}
                    onClick={() => void post(`/revisions/${r.id}/restore`, {}, 'Put these settings back? The current ones are kept in the history.')}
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
