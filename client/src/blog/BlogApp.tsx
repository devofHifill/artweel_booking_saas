import { createContext, useContext, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api, BlogShell, EDITOR_BASE, Icon, LoadingRegion, NoBlogAccess, SkeletonList } from './host';
import type { ReactNode } from 'react';
import type { BlogMe } from './types';
import Posts from './Posts';
import PostEditor from './PostEditor';
import { Authors, Categories } from './Taxonomy';
import './blog.css';

/**
 * The blog editor: its own shell, like the platform surface.
 *
 * Writers are usually NOT platform admins and often belong to no studio, so
 * App.tsx branches here before the studio checks. Who gets in is decided by
 * the server: GET /api/blog-admin/me 404s for everyone without blog access,
 * and this page then says only what a wrong address would say.
 */

const BlogMeContext = createContext<BlogMe | null>(null);

export function useBlogMe(): BlogMe {
  const me = useContext(BlogMeContext);
  if (!me) throw new Error('useBlogMe outside BlogApp');
  return me;
}

/**
 * Room for the host's own screens in this shell.
 *
 * BookAIHub puts the site's robots.txt, llms.txt and sitemap settings here.
 * They are the host's: every platform has its own, and a blog mounted on a
 * site that manages its own crawl rules must not acquire an editor for them.
 * Shown to editors only, after the blog's own entries.
 */
export type BlogAppExtras = {
  nav: ReactNode;
  routes: ReactNode;
};

export default function BlogApp({ extras }: { extras?: BlogAppExtras } = {}) {
  const [me, setMe] = useState<BlogMe | null>(null);
  const [state, setState] = useState<'checking' | 'allowed' | 'denied'>('checking');

  useEffect(() => {
    let cancelled = false;
    api
      .get<BlogMe>('/api/blog-admin/me')
      .then((res) => {
        if (cancelled) return;
        setMe(res);
        setState('allowed');
      })
      .catch(() => !cancelled && setState('denied'));
    return () => {
      cancelled = true;
    };
  }, []);

  if (state === 'checking') {
    return (
      <LoadingRegion label="Loading">
        <SkeletonList count={2} lines={3} />
      </LoadingRegion>
    );
  }

  /*
    Unlike /admin, the editor is not a secret — writers are sent here — so the
    page can say what to do. The server still answers 404 to the API.
  */
  if (state === 'denied' || !me) return <NoBlogAccess />;

  const editor = me.role === 'EDITOR';

  return (
    <BlogMeContext.Provider value={me}>
      <BlogShell
        me={me}
        nav={
          <nav className="nav">
            <p className="nav-group">Blog</p>
            <NavLink to={EDITOR_BASE} end>
              <Icon name="edit" />
              Posts
            </NavLink>
            {editor && (
              <>
                <NavLink to={`${EDITOR_BASE}/authors`}>
                  <Icon name="staff" />
                  Authors
                </NavLink>
                <NavLink to={`${EDITOR_BASE}/categories`}>
                  <Icon name="packs" />
                  Categories
                </NavLink>
                {extras?.nav}
              </>
            )}
          </nav>
        }
      >
        {/* Absolute paths: the host renders this directly, with no parent route. */}
        <Routes>
          <Route path={EDITOR_BASE} element={<Posts />} />
          <Route path={`${EDITOR_BASE}/posts/:id`} element={<PostEditor />} />
          {editor && <Route path={`${EDITOR_BASE}/authors`} element={<Authors />} />}
          {editor && <Route path={`${EDITOR_BASE}/categories`} element={<Categories />} />}
          {editor && extras?.routes}
          <Route path="*" element={<Navigate to={EDITOR_BASE} replace />} />
        </Routes>
      </BlogShell>
    </BlogMeContext.Provider>
  );
}
