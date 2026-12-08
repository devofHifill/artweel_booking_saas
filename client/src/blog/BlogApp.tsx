import { createContext, useContext, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Shell } from '../components/Shell';
import { Icon } from '../components/Icon';
import { LoadingRegion, SkeletonList } from '../components/states';
import { ThemeToggle } from '../components/ThemeToggle';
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

export default function BlogApp() {
  const { user, signOut } = useAuth();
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
  if (state === 'denied' || !me) {
    return (
      <div className="login">
        <div className="card">
          <h2>No blog access yet</h2>
          <p className="sub">
            {user?.email} can't write for the blog yet. Ask the BookAIHub team to add this email on their Blog team page, then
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

  const editor = me.role === 'EDITOR';

  return (
    <BlogMeContext.Provider value={me}>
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
            <nav className="nav">
              <p className="nav-group">Blog</p>
              <NavLink to="/blog-editor" end>
                <Icon name="edit" />
                Posts
              </NavLink>
              {editor && (
                <>
                  <NavLink to="/blog-editor/authors">
                    <Icon name="staff" />
                    Authors
                  </NavLink>
                  <NavLink to="/blog-editor/categories">
                    <Icon name="packs" />
                    Categories
                  </NavLink>
                </>
              )}
            </nav>

            <div className="spacer" />

            <div className="admin-who">
              <strong>{user?.email}</strong>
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
        {/* Absolute paths: App.tsx renders this directly, with no parent route. */}
        <Routes>
          <Route path="/blog-editor" element={<Posts />} />
          <Route path="/blog-editor/posts/:id" element={<PostEditor />} />
          {editor && <Route path="/blog-editor/authors" element={<Authors />} />}
          {editor && <Route path="/blog-editor/categories" element={<Categories />} />}
          <Route path="*" element={<Navigate to="/blog-editor" replace />} />
        </Routes>
      </Shell>
    </BlogMeContext.Provider>
  );
}
