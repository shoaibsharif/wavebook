# WaveBook

WaveBook is a personal work log for an independent business. Enter completed hours in the app or through an MCP client. Publish selected columns for a client and generate an invoice from that exact version when needed.
![WaveBook time tracking with synthetic entries](docs/time-tracking.png)

[Mobile view](docs/mobile.png) · [Share and export](docs/share-export.png) · [Sample work log](docs/example-work-log.pdf)


## Run locally

Use Node.js 26 and npm. The app runs on the local Cloudflare runtime. A Cloudflare account is unnecessary for local use.

```sh
npm ci
npm run dev
```

1. Open [WaveBook on your computer](http://127.0.0.1:5173).
2. On the first run, copy the value of `WAVEBOOK_SETUP_KEY` from the generated `.dev.vars` into the setup form. Choose a name, email, and password. Setup closes once the owner exists. Keep your password in a password manager. There is no email reset flow.
3. Add a client. Set an optional hourly rate and enter project names on separate lines.
4. Enter a description and decimal hours. Paste multiple HTTPS pull request links separated by spaces. **Add project & note** reveals the optional project and private note.
5. Select **Add column** for a text field, number, or URL. Click a cell to fill it. Use the column header to rename, move, or archive it.

The local database lives under `.cloudflare/state/`. Keep this directory and `.dev.vars` private. Download a backup before changing machines or clearing local state. The preview and development servers use the same local origin and business. Run only one at a time.

## Connect an MCP client

Copy the address in **Settings**. Use Streamable HTTP with OAuth and a client that supports dynamic client registration and PKCE. A client on another machine needs a reachable HTTPS installation.

The endpoint is `/api/mcp`. The local URL is `http://127.0.0.1:5173/api/mcp`. Approve only a connection you started. Check the callback address. Clear the edit permission for read-only access. Use **Settings** to disconnect a client.

| Tool | Inputs |
| --- | --- |
| `list_clients` | No arguments. Returns client IDs, names, and projects. |
| `list_columns` | No arguments. Returns active custom field IDs and types. |
| `list_work` | Supply `clientId` and `month` in YYYY-MM format. Private notes are excluded. |
| `log_work` | Supply `clientId`, `date`, `description`, whole `minutes`, and a unique `requestId`. Optional `project`, `prs`, and `fields` attach details. |
| `update_work` | Supply the full replacement entry, its `id`, the current `expectedRevision`, and a new `requestId`. Preserve any active field values you want to keep. |

Use a UUID for each new write. Reuse it for retries of the same request. The app rejects stale edits. Custom field values are strings keyed by column ID. MCP access covers the entire business's work logs, including custom columns excluded from reports. It cannot publish links or issue invoices.

## Share a month and bill for it

**Share & export** opens a preview. The link, PDF, and CSV contain only selected columns. Excluding hours removes the total. New custom fields are private by default. Anyone with the link can read that version. Copy it before reloading. The server stores a digest and cannot return the original secret later.

Select **Reports** to review a version, replace a lost link, or revoke access. Replacement invalidates the old link. A file someone downloaded remains available to them. Changes to a shared month require a new publication. Downloading fewer columns leaves existing links alone.

Choose **Create invoice** on a version. Check the rate and amount, then create a draft. A draft reserves the underlying entries. Discard it to release them. Issuing assigns an invoice number and locks the invoice. Download its PDF with an optional active report link or appended report. WaveBook sends no email.

Invoices support a single hourly rate and two-decimal currencies. The app calculates the amount from the saved minutes and rounds the final line once. The app does not handle tax rules, credits, partial billing, or payments.

## Back up and recover

Select **Settings** and **Download backup**. Protect the JSON file like a private copy of the business. It contains private notes, entries, reports, invoice details, and billing claims. It excludes login data, sessions, OAuth grants, and share tokens.

Set up an owner in a new, empty installation. Choose **Restore backup** there. Verify the latest month and invoice, then reconnect MCP clients and issue new links as needed. Restore refuses to overwrite existing data.

## Verify a change

```sh
npm run check
npm test
npm run build
npx playwright install chromium
npm run verify
```

Close the local app before `npm run verify`. To use an installed Chromium, set `CHROMIUM_PATH` to its executable and skip the browser download. Verification starts two isolated local workspaces. It checks onboarding, MCP authorization, edits, a 103.5-hour report, client links, mobile layout, file downloads, invoicing, and restore. The output gives a temporary directory for the synthetic documents and screenshots.

Use `npm run preview` to inspect the production build locally. The PDF library loads on demand. The app includes Noto Sans under its [font license](public/fonts/OFL.txt). Characters outside the font's coverage may need another font.

## Host on Cloudflare

Use one installation per business. One [TanStack Start Worker](https://developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/) serves the app and MCP endpoint. A SQLite-backed Durable Object owns the business and auth tables. Business commands use synchronous SQL transactions. Better Auth uses Drizzle and its [MCP plugin](https://better-auth.com/docs/plugins/mcp). The browser renders PDF and CSV files. The app requires no external database or file bucket.

1. Select a unique Worker name in `cloudflare.config.ts`. Find the HTTPS origin the owner will use.
2. Prepare an untracked file named `.env.production.local` with the same four names as `.dev.vars.example`. Set `WAVEBOOK_ORIGIN` to the exact HTTPS origin without a path or trailing slash. Set `WAVEBOOK_TIMEZONE` to an IANA name such as `America/Chicago`.
3. Generate separate random production values for `BETTER_AUTH_SECRET` and `WAVEBOOK_SETUP_KEY`. Run `openssl rand -hex 32` twice. Preserve the auth secret across releases. Never reuse development secrets.
4. Authenticate the [Cloudflare CLI](https://developers.cloudflare.com/cf/projects/) for the intended account. Run the build and dry run before deploying.

```sh
npm run build
npx cf deploy --prebuilt --dry-run
```

When ready to publish the Worker, run `npx cf deploy --prebuilt --secrets-file .env.production.local`. Complete owner setup over HTTPS. Sign in, connect the intended MCP client, and confirm backup recovery before relying on the installation for business records.

## Project status

This independent implementation takes inspiration from [Freshbos](https://github.com/wesbos/freshbos). It targets one owner with a modest workload. Workspace reads currently load the full local business history. A published version stores the selected report data, so large reports also consume database space. The repository has no application license yet. Choose one before releasing the source.
