# How time, invoices and reports fit together

WaveBook uses the FreshBos model of direct invoicing. The owner can draft an invoice from unbilled time or enter line items directly. Reports read the current workspace, so running or exporting a report never reserves time or changes an invoice.

## One workspace per installation

[The Worker](../src/server.ts) routes pages to TanStack Start. API and OAuth discovery requests go to the installation's [WorkspaceObject](../src/server/workspace.ts). The object owns a SQLite database with business records and Better Auth tables.

Owner setup requires a setup key and closes after the first account is created. The [workspace layout](../src/routes/_workspace.tsx) checks the session before loading private data in the browser. It stays mounted across `/clients`, `/time-tracking`, `/invoices`, `/reports` and `/settings`. The Durable Object checks access on every private API request. The plain header shows the business name when configured. TanStack Router handles navigation and UI SDK provides controls, dialogs and popovers.

The browser sends commands to `/api/run`. The [store](../src/server/store.ts) applies each command in a synchronous transaction. A receipt records the request ID, an action fingerprint and the result ID. Identical retries return the original ID. Reusing the request ID with a different action fails. Time edits and draft edits check the revision the writer read. The workspace refreshes after a command and checks for changes on focus and while the page is visible.

## Clients, projects and services

A client has billing contact details, a currency, an hourly rate and optional payment terms. Projects belong to one client and choose a billing method. Services are shared across projects and specify a default rate and billable flag. Archiving keeps the history available. Settings holds the business profile, logo, week start, invoice numbering, rates, payment terms, tax and appearance defaults.

[Time tracking](../src/ui/TimeTracking.tsx) stores a date, optional client, project and service, a note, a billable flag and integer minutes. A blank duration stays distinct from zero. An entry without a client represents internal work. The live timer stores its assignment, start time and accumulated seconds so it can pause and resume across reloads.

- **Day** shows individual entries and a strip of daily totals.
- **Week** groups entries by assignment in a matrix. Editing a cell saves on blur or Enter. Copying a week can include minutes or just the rows.
- **Month** shows a calendar with daily and weekly totals. Selecting a date opens Day.
- **All** supports search, date and assignment filters, billing status, CSV export and invoice generation from selected entries.

## Direct invoicing and locked records

The [time calculations](../src/lib/time.ts) resolve a rate using an explicit override, the project's billing method and the available service, project, client and business rates. A flat-rate project has no implicit hourly charge. Each hourly entry rounds to cents before grouping. Detailed, grouped and simple invoice lines preserve the sum of those amounts.

The store validates every selected entry before creating the draft. Each must be unclaimed, billable, for the same client and have positive minutes. A unique entry ID in `wb_claims` binds that entry to one invoice. The draft and all claims are written together. A claimed entry is locked even when the owner edits the invoice lines. Discarding a draft releases its claims.

The [draft editor](../src/ui/InvoiceEditor.tsx) starts with a copy of the billing defaults and client information. The owner can change the header, design, labels, dates, line items, discount, tax and payment instructions. [Invoice calculations](../src/lib/invoice.ts) apply the discount before tax. The server computes the amount on save. Issuing fixes the invoice number and issue date, locks the document and retains the claims. Sent and paid records can still change. Unpaid issued invoices become overdue after their due date.

The public [invoice route](../src/routes/i.$token.tsx) at `/i/$token` sits outside the owner layout. It makes one credential-free request to `/api/shared-invoice/$token` and checks again when the tab becomes visible. Only a token digest is stored. Replacing or revoking the link invalidates the previous URL. The response omits internal IDs, time claims and payment notes. The public page and invoice PDF use the client-facing invoice design.

## Live business reports

The [catalog and calculations](../src/lib/analytics.ts) drive the hub at `/reports` and viewer at `/reports/$kind`. Date bounds are inclusive. The default period is This Year except for Accounts Aging. Search, dates, client, currency and applicable status filters are stored in the URL. Each result uses one currency, with no exchange-rate conversion.

| Report             | Source and date basis                                                                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Revenue by Client  | Issued invoices by issue date, grouped by client with billed, collected and outstanding totals                                                                                   |
| Invoice Details    | Drafts and issued invoices by issue date and display status, including line subtotal, discount, tax and paid date                                                                |
| Accounts Aging     | Currently unpaid issued invoices aged at the selected end date or today. Missing and future due dates stay current. Overdue buckets cover 1–30, 31–60, 61–90 and 91 or more days |
| Payments Collected | Paid issued invoices by payment date, with the owner's payment note                                                                                                              |
| Time Entry Details | Entries by work date and billing status, using the current hourly rates and client currency or business default. Blank durations add no minutes or value                         |
| Sales Tax Summary  | Taxed issued invoices by issue date, grouped by tax name, rate and registration number. Taxable sales exclude discounts                                                          |

The same filtered data supplies the summary cards, table, totals and [downloads](../src/lib/download.ts). CSV quotes every field and escapes potential spreadsheet formulas. Landscape PDFs repeat table headings and use the business name, report title, period and page numbers. Both files are generated in the browser. Reports have no saved versions or public links.

## MCP access and backup

MCP clients use OAuth with PKCE, owner consent at `/connect` and a token for `/api/mcp`. The server checks the saved grant on each request. The [MCP tools](../src/server/mcp.ts) use the same store and command validation as the browser.

- `work:read` exposes `list_clients`, `list_projects`, `list_services`, `list_time`, `list_invoices`, `get_invoice` and `get_billing_profile`.
- `work:write` adds `log_time`, `update_time`, `draft_invoice` and `update_invoice_draft`. Issuing, payment changes and public sharing remain owner actions.

[Backup v3](self-hosting.md#back-up-and-restore) includes the business records, billing settings, timer, invoice sequence and revision. Restore validates references, amounts and unique claims before writing to an empty workspace. It rebuilds claims from invoice entry IDs. Owner credentials, OAuth grants and share tokens stay outside the backup.
