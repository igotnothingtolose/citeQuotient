# Sign-in (Supabase Auth)

Step 03 signs people in three ways (SP-02): Google, a magic link, and email and password with the email confirmed first. The local Supabase gets its Auth settings from `packages/db/supabase/config.toml`. A hosted project (staging, later production) gets the same settings by hand, in its dashboard, before the first step 03 deploy. A founder does this. Each setting below names the `config.toml` line it mirrors and the decision behind it.

Every secret here (the SMTP password, Google's client secret) is entered only in the Supabase dashboard, never in the repo, a log or a chat (SP-32).

## 1. URLs (Authentication → URL Configuration)

| Setting       | Value                                                                        | `config.toml`              |
| ------------- | ---------------------------------------------------------------------------- | -------------------------- |
| Site URL      | The web app's address: for staging, the `staging` branch URL Vercel shows    | `site_url`                 |
| Redirect URLs | `<site URL>/auth/callback` only (Google, and Supabase's default email links) | `additional_redirect_urls` |

Our email links start from the Site URL (decision S03-16), so it must be the address people use. Keep the redirect list to that one entry: Supabase sends people only to addresses on it.

## 2. Email sign-in (Authentication → Sign In / Providers → Email)

| Setting                    | Value       | `config.toml`                 |
| -------------------------- | ----------- | ----------------------------- |
| Enable email provider      | On          | `[auth.email] enable_signup`  |
| Confirm email              | On          | `enable_confirmations = true` |
| Minimum password length    | 8           | `minimum_password_length = 8` |
| Email OTP expiration       | 900 seconds | `otp_expiry = 900`            |
| Allow new users to sign up | On          | `[auth] enable_signup`        |

Password sign-ups cannot sign in until they confirm their address (step 03 section 4.1). The sign-in pages say links expire in 15 minutes, which is the 900 seconds here.

## 3. Email templates (Authentication → Emails → Templates)

Copy each file's text from `packages/db/supabase/templates/` into the template of the same purpose, with the subject `config.toml` gives it:

| Template       | File                | Subject                    |
| -------------- | ------------------- | -------------------------- |
| Confirm signup | `confirmation.html` | Confirm your email address |
| Magic link     | `magic_link.html`   | Your sign-in link          |
| Reset password | `recovery.html`     | Reset your password        |

Each links to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=…`. The page there signs the person in only when they press Continue, so mail scanners cannot use the link up, and the link works in any browser (S03-16). Leave the other templates (invite, email change) as they are: step 03's invites are the app's own emails.

## 4. Sending email (Authentication → Emails → SMTP Settings)

Supabase's built-in sender only delivers to the project team's own addresses, a few an hour, so real sign-ups need our own sender. It waits for the sending domain (decision D1, still open):

1. In Resend, add and verify the sending domain: the SPF, DKIM and DMARC records it lists go into the domain's DNS.
2. In Resend, create an API key with sending access to that domain only.
3. In Supabase, turn on custom SMTP: host `smtp.resend.com`, port `465`, username `resend`, password that API key, sender address `no-reply@<domain>`, sender name the product name.

Acceptance criterion: magic-link and invite emails arrive from our domain and pass SPF, DKIM and DMARC (step 03 section 7). Check with the email's headers (Gmail: ⋮ → Show original). Invites are the app's own emails: section 7 sets them up.

## 5. Rate limits (Authentication → Rate Limits)

The web app calls Auth from its server, so Auth counts every visitor's requests against the server's address. The per-visitor limits are the app's own (S03-14): password sign-in 30 per IP and 10 per address in 15 minutes; emails 20 per IP and 5 per address an hour; Google 30 per IP in 15 minutes. Raise Auth's limits so they sit above the app's and do not refuse many people at once:

| Limit                            | Suggested                                                                |
| -------------------------------- | ------------------------------------------------------------------------ |
| Sign-ups and sign-ins, per 5 min | 1,000                                                                    |
| Token verifications, per 5 min   | 1,000                                                                    |
| Token refreshes, per 5 min       | 3,000                                                                    |
| Emails sent, per hour            | Within the email plan: Resend's free plan sends 100 a day, so 30 an hour |

Supabase sends each address at most one confirmation or reset email a minute; the local config matches (`max_frequency = "60s"`).

## 6. Google (Authentication → Sign In / Providers → Google)

The Google button appears only once Google is on here (the app reads the project's public Auth settings). The OAuth client belongs to a Google Cloud project the founders own:

1. Google Cloud console → new project → **Google Auth Platform**. Branding: the app name, a support email, the app's home page, privacy policy `<site URL>/privacy` and terms `<site URL>/terms`. Authorized domains: the app's domain and `<project-ref>.supabase.co`. Audience: External.
2. Clients → **Create client** → Web application. Authorized JavaScript origins: the Site URL. Authorized redirect URIs: `https://<project-ref>.supabase.co/auth/v1/callback` (Supabase shows this callback URL on its Google page).
3. Copy the client ID and secret into Supabase's Google provider and turn it on. The secret goes only there.

Until Google verifies the branding, which needs the domain (D1) and the final legal pages (brief B8), the app is in testing: only test users added under Audience can sign in with Google (up to 100).

## 7. Invite emails (Vercel → Environment Variables)

The Team page's invites are sent by the web app through Resend's API, not by Supabase (decision S03-19). Once the sending domain is verified (section 4, step 1):

1. In Resend, create a second API key with sending access to that domain only, for the web app. Keeping it apart from Supabase's SMTP key means either can be rotated alone.
2. In Vercel, for Preview (staging) and Production: `RESEND_API_KEY` that key, `EMAIL_FROM` the sender, such as `<product name> <invites@<domain>>`, and `APP_URL` the deployment's own address (staging's branch address, or production's domain). Invite links point at `APP_URL`, never at the address a request claims.
   From step 13 the worker sends client reports from the same domain, with a third key of its own (`docs/runbooks/deployment.md`, "Client report emails").
3. Redeploy, then invite yourself from the Team page: the email should come from the sending domain, pass SPF, DKIM and DMARC, and its link should open `APP_URL`/invite/….

Each inviter can send 50 invite emails an hour, and each IP address 100 (the app's own limits), inside Resend's plan (section 5). Invite links work once and expire after 7 days; sending an invite again replaces the link.

## 8. Checks on staging (step 03 section 8, instruction 2)

1. Sign up three times: with a Google account, with a magic link, and with a password.
2. The password account cannot sign in before its confirmation link is used.
3. Each new account lands on the app after agreeing to the terms. Accounts made with Google or a first magic link see the consent page first.
4. Each email's headers show SPF, DKIM and DMARC passing.
5. An invite from the Team page arrives from the sending domain, and its link opens staging's `APP_URL` (section 7).

Locally, `config.toml` sets all of the above except Google and SMTP: emails land in the test mailbox at http://127.0.0.1:24324 (`docs/runbooks/local-development.md`), and the Google button stays hidden.
