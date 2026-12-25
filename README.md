# WaveBook

WaveBook is an open-source, self-hosted time tracker and invoicing app for freelancers and solo contractors. It runs on a single Cloudflare Worker with a SQLite-backed Durable Object, so your business data stays in your own Cloudflare account with no external database, R2 bucket, or email service required.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/shoaibsharif/wavebook)

[Deploy to Cloudflare](#deploy-to-cloudflare) · [Run locally](#run-locally) · [Connect an MCP assistant](docs/mcp.md) · [Architecture](docs/architecture.md)

![Time tracking All view showing filters, billable entries, durations, values, and Generate invoice](docs/time-tracking.png)

## Features

- **Clients, projects, and services** with per-client currency, billing address, payment terms, project billing methods (client rate, project rate, service rate, or flat rate), and reusable billable services.
- **Time tracking** across `Day`, `Week` (blur-save timesheet grid with copy previous week and copy rows), `Month` calendar, and `All` views, plus a persistent live timer, URL-persisted date-range filters, and CSV export.
- **Customizable invoices** generated directly from unbilled time (`Grouped`, `Detailed`, or `Simple` lines) or created manually. Edit drafts and unsent issued invoices directly on the invoice sheet with `Plain`, `Modern`, and `Classic` templates, `Sans`/`Serif`/`Mono` fonts, custom accent colors, logo upload, discounts, taxes, and editable labels. Sent and paid invoices lock from editing; any invoice can be deleted to release billed time and revoke its share link.
- **Plain client portal, share links, and PDFs** at `/i/:token` (single invoice), `/e/:token` (estimate review/accept), and `/c/:token` (passwordless per-client portal with balance summary, inline estimate review, open/paid invoices, optional `Pay invoice` link, single PDF, and bulk ZIP download) with live revocation and zero WaveBook branding or internal metadata.
- **Zero-config sending & opt-in email automation** with a prefilled **Send** modal (`mailto:` + copy message) out of the box, plus optional Resend integration (`RESEND_API_KEY`) for 1-click direct email delivery, delivery history, and idempotent overdue invoice reminders.
- **Six live business reports** under `/reports`: Revenue by Client, Invoice Details, Accounts Aging, Payments Collected, Time Entry Details, and Sales Tax Summary, each with URL-persisted filters, formula-safe CSV export, and plain landscape PDF export.
- **OAuth MCP server** at `/api/mcp` for reading clients, projects, services, time, invoices, and billing defaults, logging or updating time (including blank hours), and drafting invoices.

## Screenshots

<table>
  <tr>
    <td align="center"><a href="docs/week-timesheet.png"><img src="docs/week-timesheet.png" width="260" alt="Weekly timesheet grid"></a><br>Weekly timesheet</td>
    <td align="center"><a href="docs/invoices.png"><img src="docs/invoices.png" width="260" alt="Invoices dashboard with KPI cards"></a><br>Invoices dashboard</td>
    <td align="center"><a href="docs/invoice-editor.png"><img src="docs/invoice-editor.png" width="260" alt="Direct-on-invoice editor and Customize panel"></a><br>Invoice editor</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/invoice.png"><img src="docs/invoice.png" width="260" alt="Issued invoice view with Edit, Delete, Mark as sent, Mark as paid, and Share link"></a><br>Issued invoice</td>
    <td align="center"><a href="docs/public-invoice.png"><img src="docs/public-invoice.png" width="260" alt="Unauthenticated public client invoice page"></a><br>Client link (<code>/i/:token</code>)</td>
    <td align="center"><a href="docs/reports.png"><img src="docs/reports.png" width="260" alt="Reports hub with six live business reports"></a><br>Reports hub</td>
  </tr>
</table>

Sample exports: [Invoice PDF](docs/example-invoice.pdf) · [Report PDF](docs/example-report.pdf) · [Mobile view](docs/mobile.png)

## Deploy to Cloudflare

WaveBook needs only a Cloudflare account (Workers and SQLite-backed Durable Objects work on the free plan).

### One click

1. Click **Deploy to Cloudflare** above. Cloudflare clones this repository to your GitHub account, builds with `npx cf build`, and deploys with `npx cf deploy --prebuilt`.
2. In the Cloudflare dashboard, open your new Worker → **Settings → Variables and Secrets** and add these **Secrets**:
   - `WAVEBOOK_ORIGIN`: your Worker's exact HTTPS URL with no trailing slash (for example `https://wavebook.<your-subdomain>.workers.dev`, or your custom domain)
   - `BETTER_AUTH_SECRET`: a random secret of at least 32 characters (`openssl rand -hex 32`; save a copy)
   - `WAVEBOOK_SETUP_KEY`: a random setup key (`openssl rand -hex 32`) used once to create your owner account
   - `WAVEBOOK_TIMEZONE` (optional): an IANA time zone such as `America/Chicago` (defaults to `UTC`)
   - `RESEND_API_KEY` and `WAVEBOOK_EMAIL_FROM` (optional): add later only if you want direct email sending and automated overdue invoice reminders
3. Open your Worker URL, enter `WAVEBOOK_SETUP_KEY`, and create your owner account.

Future pushes to your cloned repository's `main` branch deploy automatically through Workers Builds. See [Self-host on Cloudflare](docs/self-hosting.md) for custom domains, MCP behind Bot Fight Mode, backups, and password recovery.

### Command line

Use Node.js 24.13+ (or 26) and npm.

```sh
git clone https://github.com/shoaibsharif/wavebook.git
cd wavebook
npm ci
npx cf auth login
```

Create an untracked `.env.production.local` file in the project root (see [.dev.vars.example](.dev.vars.example)):

```ini
WAVEBOOK_ORIGIN=https://wavebook.<your-subdomain>.workers.dev
WAVEBOOK_TIMEZONE=America/Chicago
WAVEBOOK_SETUP_KEY=<openssl rand -hex 32>
BETTER_AUTH_SECRET=<openssl rand -hex 32>
```

Build and deploy with your secrets on the first rollout:

```sh
npm run build
npx cf deploy --prebuilt --secrets-file .env.production.local
```

Open the deployed HTTPS URL and create your owner account using `WAVEBOOK_SETUP_KEY`. For later updates, run `npm run deploy`.

## Run locally

Local development runs completely on your computer without a Cloudflare account.

```sh
git clone https://github.com/shoaibsharif/wavebook.git
cd wavebook
npm ci
npm run dev
```

1. Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Visits to `http://localhost:5173` redirect there automatically.
2. Copy `WAVEBOOK_SETUP_KEY` from the generated `.dev.vars` file into **Setup key** and create your owner account.
3. Add a client (and optional projects) under **Clients**, add services and billing defaults under **Settings**, log time under **Time tracking**, and click **Generate invoice** to draft and customize your first invoice.

Keep `.dev.vars` and `.cloudflare/state/` private. [Download a backup](docs/self-hosting.md#back-up-and-restore) from **Settings** before clearing local state.

## Documentation and development

- [Self-host on Cloudflare](docs/self-hosting.md): one-click and CLI deploys, custom domains, backups, and password recovery.
- [Connect an MCP assistant](docs/mcp.md): OAuth setup and all 11 read/write MCP tools.
- [Architecture notes](docs/architecture.md): SQLite Durable Object schema, invoicing invariants, and security model.
- [Contribution guide](CONTRIBUTING.md): formatting (`npm run format`), linting (`npm run lint`), unit tests (`npm test`), and full browser/MCP verification (`npm run verify`).

## License

WaveBook is an independent implementation inspired by [Freshbos (BosBooks)](https://github.com/wesbos/freshbos). The application uses the [MIT license](LICENSE). The bundled Noto Sans files use the [SIL Open Font License](public/fonts/OFL.txt).
