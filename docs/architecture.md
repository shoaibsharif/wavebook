# How time, invoices and reports fit together

WaveBook uses the FreshBos model of direct invoicing. The owner can draft an invoice from unbilled time or enter line items directly. Reports read the current workspace, so running or exporting a report never reserves time or changes an invoice.

## One workspace per installation

[The Worker](../src/server.ts) routes pages to TanStack Start. API and OAuth discovery requests go to the installation's [WorkspaceObject](../src/server/workspace.ts). The object owns a SQLite database with business records and Better Auth tables.

Owner setup requires a setup key and closes after the first account is created. The [workspace layout](../src/routes/_workspace.tsx) checks the session before loading private data in the browser. It stays mounted across `/clients`, `/time-tracking`, `/expenses`, `/invoices`, `/reports` and `/settings`. The Durable Object checks access on every private API request. The plain header shows the business name when configured. TanStack Router handles navigation and UI SDK provides controls, dialogs and popovers.

The browser sends commands to `/api/run`. The [store](../src/server/store.ts) applies each command in a synchronous transaction. A receipt records the request ID, an action fingerprint and the result ID. Identical retries return the original ID. Reusing the request ID with a different action fails. Time edits and draft edits check the revision the writer read. The workspace refreshes after a command and checks for changes on focus and while the page is visible.

## Clients, projects and services

A client has billing contact details, a currency, an hourly rate and optional payment terms. `/clients` lists clients with unbilled and outstanding totals and links to `/clients/$clientId` for project budgets, billing history and client portal management. Projects belong to one client, choose a billing method and can carry an optional hours or amount budget. Services are shared across projects and specify a default rate and billable flag. Archiving keeps the history available. Settings holds the business profile, logo, week start, invoice and estimate numbering, rates, payment terms, mileage defaults, optional payment link, tax, appearance defaults and opt-in email settings.

[Time tracking](../src/ui/TimeTracking.tsx) stores a date, optional client, project and service, a note, a billable flag and integer minutes. A blank duration stays distinct from zero. An entry without a client represents internal work. The live timer stores its assignment, start time and accumulated seconds so it can pause and resume across reloads.

- **Day** shows individual entries and a strip of daily totals.
- **Week** groups entries by assignment in a matrix. Editing a cell saves on blur or Enter. Copying a week can include minutes or just the rows.
- **Month** shows a calendar with daily and weekly totals. Selecting a date opens Day.
- **All** supports search, date and assignment filters, billing status, CSV export and invoice generation from selected entries.

## Direct invoicing and locked records

The [time calculations](../src/lib/time.ts) resolve a rate using an explicit override, the project's billing method and the available service, project, client and business rates. A flat-rate project has no implicit hourly charge. Each hourly entry rounds to cents before grouping. Detailed, grouped and simple invoice lines preserve the sum of those amounts.

The store validates every selected time entry and billable expense before creating the draft. Time entries bind uniquely in `wb_claims` and billable expenses bind uniquely in `wb_expense_claims`; both are written atomically with the draft and released if the draft or invoice is discarded. Expenses record regular tax-inclusive amounts or mileage trips stored as integer hundredths (`distanceHundredths`) and tenths of a cent (`rateMills`). Expense invoice lines default to `taxable: false` so tax-inclusive reimbursements are not double-taxed.

The [draft editor](../src/ui/InvoiceEditor.tsx) starts with a copy of the billing defaults and client information. The owner can change the header, design, labels, dates, line items, per-line tax flags, discount, tax and payment instructions. [Invoice calculations](../src/lib/invoice.ts) apply discounts proportionally across taxable and non-taxable lines before tax. The server computes amounts on save. Issuing fixes the invoice number and issue date, locks the document and retains claims. Partial and full payments record in `wb_payments` with amount, date, method and note; paid totals and remaining balances derive from that ledger. Unpaid or partially paid issued invoices become overdue after their due date.

Estimates live under `/invoices/estimates` and share the document editor and PDF layout; clients respond via `/e/$token` or `/c/$token` with optimistic revision checks, and the owner can convert an estimate to an invoice draft in one click. Recurring schedules live under `/invoices/recurring` and run via `WorkspaceObject`'s Durable Object alarm (`Store.nextWakeAt` and `Store.runDueJobs`) with per-schedule idempotency, DST-safe local midnight scheduling, and `auto_draft` or `auto_issue` modes. Bulk PDF export packages selected invoice PDFs in the browser using an uncompressed STORE ZIP writer in [zip.ts](../src/lib/zip.ts).

The public [invoice route](../src/routes/i.$token.tsx) at `/i/$token`, [estimate route](../src/routes/e.$token.tsx) at `/e/$token`, and [client portal route](../src/routes/c.$token.tsx) at `/c/$token` sit outside the owner layout. Each makes credential-free requests to `/api/shared-invoice/$token`, `/api/shared-estimate/$token`, or `/api/portal/$token`, sets `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, and `Content-Security-Policy: frame-ancestors 'none'`, and refreshes when the tab becomes visible. Only SHA-256 token digests are stored. Replacing or revoking a link invalidates the previous URL immediately. Public responses omit internal UUIDs, time/expense claims, private payment notes, owner estimate notes, and email logs. Portal estimate actions identify estimates with a portal-scoped HMAC reference and enforce optimistic revision checks through `Store.respondToEstimate`.

Optional payment links (`inherit`, `none`, or `custom`) require literal `https://` URLs with no embedded credentials or control characters and render a single `Pay invoice` action with the destination hostname and remaining balance on unpaid or partially paid invoices. Direct email sending (`POST /api/send-email`) and automated overdue reminders unlock only when `RESEND_API_KEY` is configured; manual sends persist only a SHA-256 payload digest (never raw bodies or share tokens) and overdue reminders share `WorkspaceObject`'s single Durable Object alarm coordinator alongside recurring invoices with per-step idempotency and error classification.

## Live business reports

The [catalog and calculations](../src/lib/analytics.ts) drive the hub at `/reports` and viewer at `/reports/$kind`. Date bounds are inclusive. The default period is This Year except for Accounts Aging. Search, dates, client, currency and applicable status filters are stored in the URL. Each result uses one currency, with no exchange-rate conversion.

| Report             | Source and date basis                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Revenue by Client  | Issued invoices by issue date, grouped by client with billed, collected and outstanding totals                                                                                                   |
| Invoice Details    | Drafts and issued invoices by issue date and display status, including line subtotal, discount, tax and paid date                                                                                |
| Accounts Aging     | Currently unpaid issued invoices aged at the selected end date or today. Missing and future due dates stay current. Overdue buckets cover 1–30, 31–60, 61–90 and 91 or more days                 |
| Payments Collected | Paid issued invoices by payment date, with the owner's payment note                                                                                                                              |
| Time Entry Details | Entries by work date and billing status, using the current hourly rates and client currency or business default. Blank durations add no minutes or value                                         |
| Sales Tax Summary  | Taxed issued invoices by issue date, grouped by tax name, rate and registration number. Taxable sales exclude non-taxable lines and proportional discounts                                       |
| Profit & Loss      | Cash-basis gross statement (amounts including tax) comparing live invoice payments against expenses by category and a separate calculated `Mileage *` row, with optional prior-period comparison |
| Expense Details    | Expenses and mileage by expense date, category, client/overhead and billing status, linking claimed expenses to their invoices                                                                   |

The same filtered data supplies the summary cards, table, totals and [downloads](../src/lib/download.ts). CSV quotes every field and escapes potential spreadsheet formulas. Landscape PDFs repeat table headings and use the business name, report title, period and page numbers. Both files are generated in the browser. Reports have no saved versions or public links.

## MCP access and backup

MCP clients use OAuth with PKCE, owner consent at `/connect` and a token for `/api/mcp`. The server checks the saved grant on each request. The [MCP tools](../src/server/mcp.ts) use the same store and command validation as the browser.

- `work:read` exposes `list_clients`, `list_projects`, `list_services`, `list_time`, `list_invoices`, `get_invoice`, `get_billing_profile`, and (for consent version 2+) `list_expenses`, `get_expense`, `list_estimates`, `get_estimate` and `get_report_summary`.
- `work:write` adds `log_time`, `update_time`, `draft_invoice`, `update_invoice_draft`, and (for consent version 2+) `log_expense`, `update_expense`, `remove_expense` and `draft_estimate`. Issuing, payment changes, payment links, email settings, sending emails, sending estimates, recurring automation, and public/portal sharing remain owner actions strictly outside MCP.

[Backup v7](self-hosting.md#back-up-and-restore) includes the business records (including expenses, estimates, recurring schedules, payment link preferences, and consumed reminder steps), billing settings, timer, sequences and revision. Restore upgrades older v3/v4/v5/v6 backups automatically, validates references, amounts, payment URLs, mileage precision and unique claims before writing to an empty workspace, imports recurring schedules paused and overdue reminders disabled, and deletes any portal links. Owner credentials, OAuth grants, consent versions, share/portal tokens, and email delivery logs stay outside the backup. Negative expenses (vendor refunds) are deferred.
