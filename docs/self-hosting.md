# Self-host WaveBook on Cloudflare

Use one installation per business. A single Cloudflare Worker serves the web app, public invoice links (`/i/:token`), estimate links (`/e/:token`), passwordless client portals (`/c/:token`), and the MCP endpoint (`/api/mcp`). A SQLite-backed Durable Object (`WorkspaceObject`) stores your workspace. You do not need a separate database, R2 bucket, or email service.

## One-click deploy (Deploy to Cloudflare button)

Click the **Deploy to Cloudflare** button in the [README](../README.md):

1. Authorize Cloudflare to clone the repository into your GitHub account. Cloudflare configures Workers Builds automatically with `npx cf build` as the build command and `npx cf deploy --prebuilt` as the deploy command.
2. Wait for the initial build and deploy to complete. Cloudflare creates the Worker and provisions the SQLite-backed `WorkspaceObject` Durable Object automatically.
3. In the Cloudflare dashboard, open your Worker → **Settings → Variables and Secrets** and add these **Secrets**:

| Name                  | Required | Value                                                                                                                                 |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `WAVEBOOK_ORIGIN`     | Yes      | Exact HTTPS origin such as `https://wavebook.your-subdomain.workers.dev`. Omit the path and trailing slash.                           |
| `BETTER_AUTH_SECRET`  | Yes      | A stable random value of at least 32 characters (`openssl rand -hex 32`). Keep a copy in a password manager                           |
| `WAVEBOOK_SETUP_KEY`  | Yes      | A separate random value (`openssl rand -hex 32`) used once to create the owner account                                                |
| `WAVEBOOK_TIMEZONE`   | Optional | IANA time zone such as `America/Chicago` (defaults to `UTC`). Controls today's date, recurring runs, and reminder hours               |
| `RESEND_API_KEY`      | Optional | Resend API key to unlock 1-click direct email sending and gentle overdue invoice reminders. Omit for zero-config `mailto:` sending    |
| `WAVEBOOK_EMAIL_FROM` | Optional | Default sender email (such as `billing@yourdomain.com`) on a domain verified in Resend. Can also be set or overridden in **Settings** |

4. Open your Worker's HTTPS URL. Enter `WAVEBOOK_SETUP_KEY` and create your owner account.
5. Sign out, then sign back in. Open **Settings** to configure your business details, invoice defaults, and services.

To apply Durable Object code updates immediately on every push instead of waiting for hibernation, change the deploy command under **Worker → Settings → Build** to `npx cf deploy --prebuilt --durable-objects-code-update-mode immediate`.

## Deploy from the command line

### 1. Prepare the installation

1. Install Node.js 24.13+ (or 26). Clone the repository and run `npm ci` in the project directory.
2. Sign in to the intended Cloudflare account with the [Cloudflare CLI](https://developers.cloudflare.com/cf/) using `npx cf auth login`.
3. In [cloudflare.config.ts](../cloudflare.config.ts), keep `worker.name` unique for your account. Do not rename `WorkspaceObject` after your first deploy.
4. Create an untracked `.env.production.local` file in the repository root with restricted permissions (`chmod 600 .env.production.local`) containing `WAVEBOOK_ORIGIN`, `WAVEBOOK_TIMEZONE`, `WAVEBOOK_SETUP_KEY`, and `BETTER_AUTH_SECRET` (see [.dev.vars.example](../.dev.vars.example)).

Run `openssl rand -hex 32` twice to generate independent values for `WAVEBOOK_SETUP_KEY` and `BETTER_AUTH_SECRET`. Never commit populated env files or reuse development secrets.

### 2. Build and deploy

Run checks and validate the package before uploading:

```sh
npm run check
npm test
npm run build
npx cf deploy --prebuilt --dry-run
```

Deploy the Worker with its secrets on the first rollout:

```sh
npx cf deploy --prebuilt --secrets-file .env.production.local
```

1. Open the HTTPS origin in `WAVEBOOK_ORIGIN` and create your owner account with `WAVEBOOK_SETUP_KEY`.
2. Sign out and back in, then open **Settings** to verify your time zone and MCP URL.
3. If moving an existing business, restore your backup from **Settings** before adding data.
4. [Connect your MCP assistant](mcp.md) if desired.

For future updates, pull the latest commits, run `npm ci && npm run check && npm test`, and deploy with:

```sh
npm run deploy
```

`cf deploy` preserves existing Worker secrets automatically. Keep the same Worker name, `WORKSPACE_ID`, `WorkspaceObject` export, and `BETTER_AUTH_SECRET`.

### Custom domains and MCP behind Bot Fight Mode

You can attach a custom domain under **Worker → Settings → Domains & Routes**, then update `WAVEBOOK_ORIGIN` to match `https://your-domain.example` (no trailing slash).

If your custom domain uses Cloudflare's free **Bot Fight Mode**, automated MCP clients may receive an HTTP 403 challenge on `/api/mcp`. Either disable Bot Fight Mode on that zone or host WaveBook on your `*.workers.dev` origin (setting `WAVEBOOK_ORIGIN` to that URL).

## Change or reset the owner password

If you know your password, open **Settings → Change password**. Enter your current password and the new password twice. Saving keeps your current browser signed in and signs out all other sessions.

If you are locked out, use the Cloudflare account that manages your Worker. WaveBook does not send reset emails, and `WAVEBOOK_SETUP_KEY` only creates the first owner.

1. Run `npx cf whoami` to verify the active Cloudflare account. Replace `wavebook` below with your deployed Worker name:

   ```sh
   npm run recovery-key -- wavebook
   ```

2. Open the private file printed by the command. It updates the Worker's `WAVEBOOK_RECOVERY` secret to the issue timestamp and SHA-256 hash while keeping the raw key on your computer.
3. Open **Forgot password?** on the sign-in page or visit `/reset-password`. Paste the key and enter a new password of 12 to 128 characters twice within one hour.
4. Sign in with your email and new password, delete the key file, and reconnect any MCP apps.

Recovery signs out all browsers and revokes MCP grants while keeping all workspace data intact. For a local installation, run `npm run recovery-key -- --local` and restart the local server.

## Back up and restore

1. In **Settings**, select **Download backup** and store the JSON file privately outside the installation.
2. To test or migrate, open a fresh empty installation and complete owner setup.
3. Open **Settings → Restore backup**, select the JSON file, and confirm.
4. Verify your clients, time entries, invoices, and next invoice number before retiring the original installation.

Backups (v7) include clients, projects, services, billing defaults (including optional payment link and email preferences), time entries, expenses, the active timer, invoices (including designs, line items, payments, payment link mode, consumed reminder steps, and claimed time/expenses), estimates, recurring schedules and runs, and sequence numbers. They exclude passwords, sessions, OAuth grants, invoice/estimate/portal share tokens, email delivery logs, and retry receipts. Restoring imports recurring schedules paused and overdue reminders disabled, and refuses to overwrite a populated workspace.

## Local development

`npm run dev` runs `scripts/init.mjs` to create `.dev.vars` if missing while preserving existing values. Local SQLite state lives under `.cloudflare/state/`. `npm run preview` builds a preview bundle and serves it on `http://127.0.0.1:5173`. Stop one before starting the other.

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Browser visits to `http://localhost:5173` redirect to `http://127.0.0.1:5173` before sign-in, while API and MCP requests must use `WAVEBOOK_ORIGIN` directly.
