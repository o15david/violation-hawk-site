# Violation Hawk site

Standalone static site for violationhawk.com. Plain HTML, CSS, and JS with no
build step, plus one Vercel serverless function for the signup form.

## Files

- `index.html` - the landing page (hero with inbox mockup, how it works,
  what we take over, comparison, pricing, FAQ, free-scan signup form)
- `styles.css` - all styling, responsive, no external assets
- `script.js` - signup form validation and submission to `/api/signup`
- `tracker.js` - first-party session tracker, loaded on every page. Records
  the path of a visit (session start with referrer, page views, section
  views, clicks, signup form steps by field name only, session end) and
  posts batches to `/api/track`. It never reads or sends typed field
  values.
- `api/track.js` - Vercel serverless function. Validates tracking event
  batches (JSON or sendBeacon text/plain) against a whitelist and inserts
  them into the Supabase `web` schema (web_sessions, web_events) using the
  `SUPABASE_SERVICE_ROLE_KEY` environment variable. Without the key it
  accepts and logs batches and still returns success. The DDL for the
  schema lives in the MAP workspace at
  `map-violation-monitoring/db/web-schema-ddl.sql`.
- `api/signup.js` - Vercel serverless function. Validates a signup and, when
  `RESEND_API_KEY` is set, emails it to hello@violationhawk.com via Resend.
  Without the key it accepts and logs the submission and still returns success.
  A signup must include `terms_accepted` set to true (the form's required
  Terms and Conditions and Privacy Policy checkbox). Requests without it are
  rejected with a 400 error.
- `vercel.json` - clean URLs, function config, basic security headers

## Deploy steps

1. Create a GitHub repo under `o15david` (for example `violation-hawk-site`)
   and push this folder to it.
2. In Vercel, import that repo as a new project. No framework preset and no
   build command: it is a static site, and Vercel picks up `api/signup.js`
   as a serverless function automatically.
3. Deploy, and confirm the site loads on its `*.vercel.app` URL and that a
   test signup returns success.
4. Add the custom domain `violationhawk.com` (and `www.violationhawk.com`)
   to the Vercel project under Settings, Domains.
5. Point Namecheap DNS at Vercel, replacing the current Namecheap URL
   forward:
   - Apex (`@`): A record to `76.76.21.21`
   - `www`: CNAME record to `cname.vercel-dns.com`
   Use the exact values Vercel shows on the Domains screen if they differ,
   since Vercel is the source of truth for its own records.
6. In the Vercel project, set the environment variable
   `SUPABASE_SERVICE_ROLE_KEY` (Production) to the service_role key from
   the Supabase project (Settings, API), so `/api/track` can store session
   events. The `web` schema DDL must also have been run once in the
   Supabase SQL editor (see above).
7. In the Vercel project, set the environment variable `RESEND_API_KEY`
   (Settings, Environment Variables) once the Resend key is available, and
   redeploy. Until then the form accepts and logs signups without emailing.
   The sending domain violationhawk.com must also be verified in Resend for
   delivery from hello@violationhawk.com to work.
8. Send a real test signup and confirm the email arrives at
   hello@violationhawk.com before announcing the URL.

## Notes

- The only email address shown anywhere on the site is
  hello@violationhawk.com.
- Copy rule for this brand: no references to AI, and no em dashes. Keep both
  rules in any future edit.
