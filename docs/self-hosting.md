# Self-host WaveBook on Cloudflare

Use one installation per business. The Worker serves the app and MCP endpoint. A SQLite-backed Durable Object stores your workspace. You do not need a separate database, object bucket, or email service.

## Prepare the installation

1. Install Node.js 26. Clone the repository and run `npm ci` in the project directory.
2. Sign in to the intended Cloudflare account with the [Cloudflare CLI](https://developers.cloudflare.com/cf/). Use `npx cf auth login`.
3. In [cloudflare.config.ts](../cloudflare.config.ts), set `worker.name` to a unique name. Choose a hostname that will reach this Worker. For a workers.dev installation, use your account's subdomain.
4. Create an untracked file called `.env.production.local` in the repository root. Restrict access to your account. Fill in the settings below.

| Name                 | Value                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| `WAVEBOOK_ORIGIN`    | Exact HTTPS origin such as `https://wavebook.your-subdomain.workers.dev`. Omit the path and trailing slash. |
| `WAVEBOOK_TIMEZONE`  | IANA time zone such as `America/Chicago`. This controls today's date in the tracker.                        |
| `WAVEBOOK_SETUP_KEY` | A new random value for the first owner setup                                                                |
| `WAVEBOOK_RECOVERY`  | Set to `disabled` for deployments. The recovery command temporarily replaces this value on the Worker.      |
| `BETTER_AUTH_SECRET` | A separate, stable random value for Better Auth                                                             |

Use the `NAME=value` format in [.dev.vars.example](../.dev.vars.example). Run `openssl rand -hex 32` twice to generate independent random values. Keep them in a password manager. Never reuse the development values or commit a populated file.

## Build and deploy

Run the checks before deploying.

```sh
npm run check
npm test
npm run build
npx cf deploy --prebuilt --dry-run
```

Check the target account, Worker name, and hostname. The next command deploys the built Worker and its production settings.

```sh
npx cf deploy --prebuilt --secrets-file .env.production.local
```

1. Open the HTTPS origin. Use the production setup key to create the owner account. Save the password in a password manager.
2. Sign out, then sign back in. Open **Settings** and check the time zone and MCP URL.
3. If you are moving an existing business, restore your backup before adding clients.
4. [Connect your assistant](mcp.md). Test one entry. Check a sample report in a signed-out window and revoke its link afterward.

A Git push only runs checks. To update an installation, back up the workspace, install the locked dependencies, rebuild, and repeat the deployment steps. Keep the same Worker name, workspace binding, and auth secret.

## Change or reset the owner password

If you know your password, open **Settings → Change password**. Enter your current password and the new password twice. Saving keeps your current session and signs out other browsers.

If you are locked out, use the Cloudflare account that manages your Worker. WaveBook does not send reset emails. The setup key only creates the first owner.

1. From the installed project, run `npx cf auth whoami` and verify the Cloudflare account. Replace `wavebook` with your deployed Worker name in the command below.

   ```sh
   npm run recovery-key -- wavebook
   ```

2. Open the private file named in the command output. The command sets the Worker's `WAVEBOOK_RECOVERY` secret to the issue time and a hash of the key. The key stays on your computer. Issuing another key replaces the previous one.
3. Open **Forgot password?** on the sign-in page or visit `/reset-password`. Paste the key and enter a new password of 12–128 characters twice. Use the key within one hour. If the Worker is still updating, wait a moment and retry.
4. Sign in with your existing email and new password. Delete the key file and reconnect any MCP apps you want to use.

Recovery signs out all browsers and revokes MCP access. It keeps clients, entries, reports, shared links and invoices. Both password flows invalidate earlier recovery keys. Keep the same Worker, workspace ID and Better Auth secret.

For a local installation, run `npm run recovery-key -- --local` and restart the dev server. This updates only the local recovery setting in `.dev.vars`.

## Back up and restore

1. In **Settings**, select **Download backup**. Store the JSON file somewhere private, separate from the installation.
2. To test recovery, create a separate empty installation. Complete owner setup there.
3. Select **Settings**, then **Restore backup**. Choose the JSON file and confirm.
4. Check client names, the most recent monthly total, and the latest invoice number. Keep the original installation until you have checked the restored data.
5. Reconnect MCP clients and create any new share links you need. Revoke old links on the original installation if it remains online.

Backups include private notes, clients, custom columns, entries, saved versions, invoices, and reserved entries. They exclude passwords, sessions, OAuth grants, share tokens, and retry receipts. After restoring, check the tracker before retrying an old write. Restore refuses to overwrite a populated workspace.

## Local development

`npm run dev` creates `.dev.vars` if the file is missing. It keeps existing values. The local SQLite data lives under `.cloudflare/state/`. Development and preview use the same local workspace. Stop one before starting the other.

Open [WaveBook](http://127.0.0.1:5173) locally. With the default configuration, browser visits to `http://localhost:5173` redirect to `http://127.0.0.1:5173` before sign-in. API and MCP clients must use the configured origin directly.

If the server reports an origin mismatch, check the scheme, hostname and port in `WAVEBOOK_ORIGIN`. Omit any trailing slash. If it reports a secret error, check that the Worker loaded a `BETTER_AUTH_SECRET` of at least 32 characters.
