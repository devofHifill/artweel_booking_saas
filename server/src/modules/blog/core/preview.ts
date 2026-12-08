import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Preview links: `<postId>.<expiry ms>.<signature>`, base64url.
 *
 * Anyone with the link can read the post until it expires — that is the point
 * (send a draft to a colleague without an account). Nothing else is granted:
 * the token names one post and cannot be widened or extended without the key.
 */

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(`blog-preview:${payload}`).digest('base64url');
}

export function makePreviewToken(secret: string, postId: string, expiresAt: Date): string {
  const payload = `${Buffer.from(postId).toString('base64url')}.${expiresAt.getTime().toString(36)}`;
  return `${payload}.${sign(secret, payload)}`;
}

export function readPreviewToken(secret: string, token: string, now: Date): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [id64, exp36, sig] = parts as [string, string, string];
  const expected = Buffer.from(sign(secret, `${id64}.${exp36}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const exp = parseInt(exp36, 36);
  if (!Number.isFinite(exp) || exp < now.getTime()) return null;
  return Buffer.from(id64, 'base64url').toString('utf8') || null;
}
