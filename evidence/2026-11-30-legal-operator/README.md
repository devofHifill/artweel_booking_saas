# Legal-operator revision: published record

**Published:** 30 November 2026, deploy finished about 07:44 UTC
(13:14 IST; 29 November, 11:44 PM Pacific).
**Release:** commit `45f79fd`, merge of PR devofHifill/artweel_booking_saas#92 (client request FB-33).
**Pre-deploy backup on the live box:** `backups/db-20261130-073412.sql.gz`, `backups/media-20261130-073412.tar.gz`.

## Live URLs (HTTPS, no sign-in, HTTP 200, no redirect)
- https://bookaihub.com/support
- https://bookaihub.com/privacy
- https://bookaihub.com/terms

## Text published
- **Terms, section 1:** "These Terms are between you and JLK Creative LLC, which operates the BookAIHub service. In these Terms, “BookAIHub,” “we,” “us,” and “our” refer to JLK Creative LLC in its operation of the BookAIHub service."
- **Privacy, section 1:** "JLK Creative LLC operates the BookAIHub service. This Privacy Policy explains how JLK Creative LLC, referred to in this policy as “BookAIHub,” “we,” “us,” or “our,” collects, uses, discloses, and protects information in connection with the BookAIHub service, including through bookaihub.com and app.bookaihub.com."
- **Support page and every footer:** "BookAIHub is a service operated by JLK Creative LLC."
- **Terms and Privacy:** "Last updated November 30, 2026."

The full pages as served are in `published-*.html`.

## Checks (signed out, no cookies)
- "JLK Creative LLC" is named as the operator on all three pages.
- "BookAIHub Inc" appears nowhere.
- No staging hosts, localhost, placeholder text, or Stripe keys or secrets.
- The footer on every page links to Support, Terms and Privacy.
- Desktop (1280px) and mobile (375px): readable, with no horizontal overflow.
- No CDN sits in front of the site (served by Traefik on the VPS), so there was no cache to purge.

## Screenshots
1. `1-terms-opening-desktop.jpg`
2. `2-privacy-opening-desktop.jpg`
3. `3-support-operator-line-desktop.jpg`
4. `4-footer-links-desktop.jpg`
5. `5-terms-opening-mobile.jpg`
6. `6-footer-links-mobile.jpg`
