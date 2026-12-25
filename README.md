# WaveBook

WaveBook is an open-source, self-hosted time tracker, expense tracker, and invoicing app for freelancers and solo contractors. It runs on a single Cloudflare Worker with a SQLite-backed Durable Object, so your business data stays in your own Cloudflare account with no external database, R2 bucket, or email service required.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/shoaibsharif/wavebook)

[Deploy to Cloudflare](#deploy-to-cloudflare) · [Run locally](#run-locally) · [Connect an MCP assistant](docs/mcp.md) · [Architecture](docs/architecture.md)

![Time tracking All view showing filters, billable entries, durations, values, and Generate invoice](docs/time-tracking.png)

## Features

- **Clients, projects, budgets, and services:** compact `/clients` directory opening a `/clients/:clientId` client hub with unbilled, outstanding, billed, and collected totals, per-client currency and payment terms, project billing methods (client rate, project rate, service rate, or flat rate), optional hour or dollar project budgets with live progress bars, and reusable billable services.
- **Time tracking:** `Day`, `Week` (blur-save timesheet grid with budget indicators, copy previous week, and copy rows), `Month` calendar, and `All` views, plus a persistent live timer, URL-persisted date filters, and CSV export.
- **Expenses, mileage, and billable reimbursements:** dedicated `/expenses` page for business expenses and calculated mileage trips (stored in exact integer hundredths and tenths of a cent, such as `$0.725/mi`), overhead vs. client tracking, formula-safe CSV export, and pulling unbilled client expenses onto invoices alongside time entries with per-line `Taxable` toggles.
- **Invoices, partial payments, and bulk ZIP export:** generate drafts from unbilled time and expenses (`Grouped`, `Detailed`, or `Simple` lines) or build manually. Edit directly on the invoice sheet with `Plain`, `Modern`, and `Classic` templates, `Sans`/`Serif`/`Mono` fonts, custom accent colors, logo upload, discounts, taxes, and editable labels. Record partial payments and deposits with method and notes, duplicate any invoice into a new draft, and download selected invoice PDFs as a client-side `.zip` archive.
- **Estimates and recurring schedules:** switch between `Invoices | Estimates | Recurring` inside `/invoices`. Share passwordless `/e/:token` estimate links where clients can accept, request changes, or decline, then convert estimates into invoices in one click. Schedule weekly, biweekly, monthly, quarterly, or yearly recurring invoices (`Save as draft` or `Auto-issue`) on Cloudflare Durable Object alarms.
- **Client portal, share links, and payment buttons:** unauthenticated, zero-branding links at `/i/:token` (single invoice), `/e/:token` (estimate review), and `/c/:token` (passwordless per-client portal with balance summary, inline estimate review, open and paid invoices, single PDF, and bulk ZIP download), with live revocation and optional universal `https://` `Pay invoice` links.
- **Zero-config sending and opt-in email automation:** a prefilled **Send** modal (`mailto:` and copy message) works out of the box with zero secrets. Add `RESEND_API_KEY` and `WAVEBOOK_EMAIL_FROM` later for 1-click direct email delivery, delivery history, and idempotent overdue invoice reminders.
- **Eight live business reports:** under `/reports`: Revenue by Client, Invoice Details, Accounts Aging, Payments Collected, Sales Tax Summary, Profit & Loss (cash-basis gross with a separate calculated `Mileage *` row and Prior Period comparison), Expense Details, and Time Entry Details, each with URL-persisted filters, formula-safe CSV export, and plain landscape PDF export.
- **OAuth MCP server:** `/api/mcp` with 20 read/write tools (12 read and 8 write under OAuth consent version 2) for reading clients, projects, services, time, expenses, estimates, invoices, billing defaults, and live report summaries, logging or updating time and expenses, and drafting estimates or invoices.

## Screenshots

<table>
  <tr>
    <td align="center"><a href="docs/week-timesheet.png"><img src="docs/week-timesheet.png" width="260" alt="Weekly timesheet grid with project budget bars"></a><br>Weekly timesheet &amp; budgets</td>
    <td align="center"><a href="docs/client-detail.png"><img src="docs/client-detail.png" width="260" alt="Client detail hub with KPIs, client portal card, and project budgets"></a><br>Client hub (<code>/clients/:id</code>)</td>
    <td align="center"><a href="docs/expenses.png"><img src="docs/expenses.png" width="260" alt="Expenses and mileage tracker with billable status badges"></a><br>Expenses &amp; mileage</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/invoices.png"><img src="docs/invoices.png" width="260" alt="Invoices dashboard with switcher, KPI cards, partial status, and bulk ZIP download"></a><br>Invoices &amp; bulk ZIP</td>
    <td align="center"><a href="docs/invoice-editor.png"><img src="docs/invoice-editor.png" width="260" alt="Direct-on-invoice editor with Customize panel and taxable toggles"></a><br>Invoice editor</td>
    <td align="center"><a href="docs/invoice.png"><img src="docs/invoice.png" width="260" alt="Issued partially paid invoice view with payment ledger, Send, Duplicate, and payment link"></a><br>Partial payments &amp; Send</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/estimates.png"><img src="docs/estimates.png" width="260" alt="Estimates dashboard with sent, accepted, and draft quotes"></a><br>Estimates dashboard</td>
    <td align="center"><a href="docs/public-estimate.png"><img src="docs/public-estimate.png" width="260" alt="Unauthenticated public estimate link with Accept and Request changes actions"></a><br>Estimate link (<code>/e/:token</code>)</td>
    <td align="center"><a href="docs/recurring.png"><img src="docs/recurring.png" width="260" alt="Recurring invoice schedules with cadence, next run, and auto-issue or draft modes"></a><br>Recurring schedules</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/client-portal.png"><img src="docs/client-portal.png" width="260" alt="Passwordless unbranded client portal with balance summary, estimate review, Pay invoice link, and bulk ZIP"></a><br>Client portal (<code>/c/:token</code>)</td>
    <td align="center"><a href="docs/public-invoice.png"><img src="docs/public-invoice.png" width="260" alt="Unauthenticated public invoice page with Pay invoice button and remaining balance"></a><br>Invoice link (<code>/i/:token</code>)</td>
    <td align="center"><a href="docs/send-modal.png"><img src="docs/send-modal.png" width="260" alt="Zero-config Send modal with prefilled message, payment link, mailto, and copy actions"></a><br>Zero-config Send modal</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/reports.png"><img src="docs/reports.png" width="260" alt="Reports hub with eight live business reports"></a><br>Reports hub (8 reports)</td>
    <td align="center"><a href="docs/profit-and-loss.png"><img src="docs/profit-and-loss.png" width="260" alt="Profit and Loss report with Prior Period comparison and separate Mileage row"></a><br>Profit &amp; Loss</td>
    <td align="center"><a href="docs/report-detail.png"><img src="docs/report-detail.png" width="260" alt="Invoice Details live report with paid and outstanding balances"></a><br>Invoice Details report</td>
  </tr>
</table>

Sample exports: [Invoice PDF](docs/example-invoice.pdf) · [Estimate PDF](docs/example-estimate.pdf) · [Profit &amp; Loss PDF](docs/example-report.pdf) · [Mobile view](docs/mobile.png)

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
3. Add a client (and optional projects with budgets) under **Clients**, add services and billing defaults under **Settings**, log time under **Time tracking** or expenses under **Expenses**, and click **Generate invoice** to draft and customize your first invoice.

Keep `.dev.vars` and `.cloudflare/state/` private. [Download a backup](docs/self-hosting.md#back-up-and-restore) from **Settings** before clearing local state.

## Documentation and development

- [Self-host on Cloudflare](docs/self-hosting.md): one-click and CLI deploys, custom domains, backups, and password recovery.
- [Connect an MCP assistant](docs/mcp.md): OAuth setup and all 20 read/write MCP tools.
- [Architecture notes](docs/architecture.md): SQLite Durable Object schema, invoicing invariants, and security model.
- [Contribution guide](CONTRIBUTING.md): formatting (`npm run format`), linting (`npm run lint`), unit tests (`npm test`), and full browser/MCP verification (`npm run verify`).

## License

WaveBook is an independent implementation inspired by [Freshbos (BosBooks)](https://github.com/wesbos/freshbos). The application uses the [MIT license](LICENSE). The bundled Noto Sans files use the [SIL Open Font License](public/fonts/OFL.txt).
