/**
 * WIRING: everything the blog editor takes from BookAIHub, in one file.
 *
 * The rest of client/src/blog is portable (fdg-blog): it imports from React,
 * react-router, TipTap, its own files and THIS file only. Porting the editor
 * to another platform means rewriting this file against that platform's UI
 * kit, keeping these names and props. WriterSignUp.tsx is BookAIHub's own and
 * does not travel.
 */
import type { ReactNode } from 'react';
import { useAuth } from '../lib/auth';
import { Shell } from '../components/Shell';
import { Icon } from '../components/Icon';
import { ThemeToggle } from '../components/ThemeToggle';
import type { BlogMe } from './types';

/** `api.get/post/patch/del<T>(path, body?)` and `api.upload<T>(path, FormData)`; throw ApiError. */
export { api, ApiError } from '../lib/api';
/**
 * Modal {title, subtitle?, onClose, children, footer?, size?}; StatusPill {status, children?};
 * DataTable {head, children, caption?}; PageHead {title, lede?, actions?};
 * Pager {page, pageSize, total, onPage, noun?}; Tabs {items, active, onChange, label}; Toolbar {children}.
 */
export { DataTable, Modal, PageHead, Pager, StatusPill, Tabs, Toolbar } from '../components/layout';
/** LoadingRegion {label?, children}; SkeletonList {count?, lines?}; SkeletonTable {rows?, cols?}. */
export { LoadingRegion, SkeletonList, SkeletonTable } from '../components/states';
/** Icon {name, size?}. Names used: edit, external, packs, plus, signout, staff. */
export { Icon };

/** Where the editor is routed. Links and redirects are built from it. */
export const EDITOR_BASE = '/blog-editor';

/** The signed-in person, for the sidebar and the no-access page. */
export function useBlogUser(): { email: string | null; signOut: () => void } {
  const { user, signOut } = useAuth();
  return { email: user?.email ?? null, signOut };
}

/** Shown to a signed-in person with no blog role. The server still 404s the API. */
export function NoBlogAccess() {
  const { email, signOut } = useBlogUser();
  return (
    <div className="login">
      <div className="card">
        <h2>No blog access yet</h2>
        <p className="sub">
          {email} can't write for the blog yet. Ask the BookAIHub team to add this email on their Blog team page, then
          reload.
        </p>
        <p>
          <button type="button" className="link" style={{ paddingLeft: 0 }} onClick={signOut}>
            Sign in with another account
          </button>
        </p>
      </div>
    </div>
  );
}

/** The editor's frame: the host's app shell around the blog's own navigation. */
export function BlogShell({ me, nav, children }: { me: BlogMe; nav: ReactNode; children: ReactNode }) {
  const { email, signOut } = useBlogUser();
  const editor = me.role === 'EDITOR';
  return (
    <Shell
      className="admin blog-admin"
      brand={
        <>
          {me.blog.title}
          <small>{editor ? 'editor' : 'writer'}</small>
        </>
      }
      sidebar={
        <>
          {nav}

          <div className="spacer" />

          <div className="admin-who">
            <strong>{email}</strong>
            <span className="sub">{editor ? 'Can publish' : 'Writes drafts; an editor publishes'}</span>
          </div>

          <a href={me.blog.url} target="_blank" rel="noopener" className="sub side-link">
            <Icon name="external" size={16} />
            View the blog
          </a>
          <a href="/" className="sub side-link">
            <Icon name="external" size={16} />
            Dashboard
          </a>

          <ThemeToggle />

          <button className="side-signout" onClick={signOut} style={{ marginTop: 12 }}>
            <Icon name="signout" size={16} />
            Sign out
          </button>
        </>
      }
    >
      {children}
    </Shell>
  );
}
