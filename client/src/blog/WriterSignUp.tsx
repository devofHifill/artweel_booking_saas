import { useState, type FormEvent } from 'react';
import { api, tokens, ApiError } from '../lib/api';
import { AuthField, AuthLayout, AuthSubmit } from '../components/AuthLayout';
import { marketingUrl } from '../lib/marketing';

/**
 * An account for writing on the blog, with no studio.
 *
 * Shown only to someone signed out at /blog-editor. The ordinary signup
 * creates a studio, which a freelance SEO writer has no use for and which
 * would count as a trial signup. The account gets no blog access by itself:
 * a platform admin grants it on the Blog team page.
 */
export default function WriterSignUp({ onSignedUp, onSwitch }: { onSignedUp: () => void; onSwitch: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    setBusy(true);
    try {
      const result = await api.post<{ tokens: { accessToken: string; refreshToken: string } }>('/api/auth/register', {
        name,
        email,
        password,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      tokens.set(result.tokens.accessToken, result.tokens.refreshToken);
      onSignedUp();
    } catch (err) {
      if (err instanceof ApiError && err.details?.length) {
        setFieldErrors(Object.fromEntries(err.details.map((d) => [d.field, d.message])));
      } else {
        setError(err instanceof Error ? err.message : 'Could not create the account.');
      }
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      title="Writer account"
      intro="For writing on the BookAIHub blog. No studio is created."
      switchLabel="I already have an account"
      onSwitch={onSwitch}
    >
      <form className="auth-form" onSubmit={submit}>
        <div aria-live="polite">{error && <div className="err auth-err">{error}</div>}</div>
        <AuthField label="Your name" autoComplete="name" value={name} onChange={setName} required />
        <AuthField label="Email" type="email" autoComplete="username" value={email} onChange={setEmail} error={fieldErrors.email} required />
        <AuthField
          label="Password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
          error={fieldErrors.password}
          hint="At least 12 characters. Length beats symbols."
          required
        />
        <AuthSubmit busy={busy} label="Create writer account" busyLabel="Creating…" />
        <p className="auth-legal">
          Then ask the BookAIHub team to give this email access to the blog. By creating an account you agree to the{' '}
          <a href={marketingUrl('/terms')} target="_blank" rel="noopener">
            Terms of Service
          </a>{' '}
          and{' '}
          <a href={marketingUrl('/privacy')} target="_blank" rel="noopener">
            Privacy Policy
          </a>
          .
        </p>
      </form>
    </AuthLayout>
  );
}
