# Connect an MCP assistant

WaveBook serves the Model Context Protocol over Streamable HTTP at `/api/mcp`. Choose a client that supports OAuth, dynamic client registration, and PKCE.

## Authorize a connection

1. Sign in to WaveBook. In **Settings**, copy the server URL under **Connected apps**.
2. Add a remote MCP server named `wavebook` in your assistant. Paste the URL and choose OAuth.
3. Start the connection. Check that the callback address belongs to your assistant.
4. For read-only access, clear the write-access checkbox if it appears. Select **Allow access**.
5. Check the permission level in **Settings**. Select **Disconnect** to revoke access.

Use `http://127.0.0.1:5173/api/mcp` for a client on the same computer as the local app. A hosted client needs a reachable HTTPS URL. Keep your setup key and owner password in WaveBook.

### Consent versions

Connections approved before expenses, estimates, and report tools were added keep access to the original 7 read tools and 4 write tools only. Disconnect and reconnect the client in **Settings** to approve the updated consent version (version 2) and unlock expenses, estimates, and report summaries.

## Tool reference

The `work:read` scope covers the workspace, including time notes, client billing details, expenses, estimates, invoices, reports, and the billing profile. Both the grant and the access token must also include `work:write` for the write tools to appear. The `offline_access` scope allows token refresh.

Only the owner can issue invoices, record payments, send estimates, convert estimates, manage recurring schedules, create public links, or delete time entries and invoices in the WaveBook UI.

| Tool                   | Access | Arguments and result                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_clients`         | Read   | Returns `clients` with contact details, rates, currencies, and payment terms.                                                                                                                                                                                                                                                                                                                                                        |
| `list_projects`        | Read   | Returns `projects` with billing methods, rates, and optional budgets (`budgetValue` is minutes for `hours`, cents for `amount`, `0` for `none`). Filter by `clientId`.                                                                                                                                                                                                                                                               |
| `list_services`        | Read   | Returns `services` with rates and billable defaults.                                                                                                                                                                                                                                                                                                                                                                                 |
| `list_time`            | Read   | Returns `entries`, `totalMinutes`, and `unbilledMinutes` for the selected dates, client, and status.                                                                                                                                                                                                                                                                                                                                 |
| `list_expenses`        | Read   | Returns paginated `expenses` (with `status` and `displayStatus`), `totalCount`, `truncated`, `nextOffset`, and full-set `totalsByCurrency`. Filter by `from`, `to`, `month`, `clientId` (`null` for overhead), `category`, `status`, `currency`, `q`, `limit` (default 100, max 500), and `offset` (default 0).                                                                                                                      |
| `get_expense`          | Read   | Pass `id` for one expense with `status` and `displayStatus` (`unbilled`, `on-draft`, `billed`, `non-billable`).                                                                                                                                                                                                                                                                                                                      |
| `list_estimates`       | Read   | Returns estimate summaries with `status`, `displayStatus`, `validUntil`, response metadata, `convertedInvoiceId`, and `activeLink` boolean (never share tokens). Filter by `clientId` and `status`.                                                                                                                                                                                                                                  |
| `get_estimate`         | Read   | Pass `id` for the estimate, resolved design (`hasLogo`, no `logoDataUrl`), `validUntil`, `displayStatus`, and `totals`. Never returns raw share tokens.                                                                                                                                                                                                                                                                              |
| `list_invoices`        | Read   | Returns `invoices` with dates, amounts, `paidTotalCents`, `balanceDueCents` (`0` for drafts), `paymentCount`, status, link availability, `entryCount`, and `expenseCount`.                                                                                                                                                                                                                                                           |
| `get_invoice`          | Read   | Pass `id` for the invoice, resolved design, totals, payments ledger, paid/balance totals, derived `paymentNote`, display status, claimed `entryIds`, and claimed `expenseIds`.                                                                                                                                                                                                                                                       |
| `get_report_summary`   | Read   | Runs any of the 8 business reports (`revenue-by-client`, `invoice-details`, `accounts-aging`, `payments-collected`, `tax-summary`, `profit-and-loss`, `expense-details`, `time-entry-details`) and returns summary KPIs, `totalsRow`, and bounded rows. Supports `from`, `to`, `clientId`, `currency`, `status`, `billingStatus`, `category`, `compare`, `q`, `includeRows` (default `true`), and `maxRows` (default 200, max 1000). |
| `get_billing_profile`  | Read   | Returns saved billing defaults (including mileage unit and optional rate in mills for v2 grants). Exposes `hasLogo` and omits image data.                                                                                                                                                                                                                                                                                            |
| `log_time`             | Write  | Creates a time entry and returns its ID, revision, and saved fields.                                                                                                                                                                                                                                                                                                                                                                 |
| `update_time`          | Write  | Updates an unclaimed time entry and returns its new revision and saved fields.                                                                                                                                                                                                                                                                                                                                                       |
| `log_expense`          | Write  | Logs an expense (`amountCents` with optional `taxCents`) or mileage trip (`mileage: { distanceHundredths, unit, rateMills }`, zero tax). Positive amounts only (vendor refunds are not supported).                                                                                                                                                                                                                                   |
| `update_expense`       | Write  | Updates an expense at `expectedRevision`. Omitted fields are preserved; `null` clears `clientId`, `projectId`, or `mileage`. Claimed expenses allow metadata edits only.                                                                                                                                                                                                                                                             |
| `remove_expense`       | Write  | Deletes an unclaimed expense at `expectedRevision`. Claimed expenses must be released from their draft invoice first.                                                                                                                                                                                                                                                                                                                |
| `draft_estimate`       | Write  | Creates a draft estimate only (never sends or creates a public link). Maps `validUntil` to the estimate expiry date.                                                                                                                                                                                                                                                                                                                 |
| `draft_invoice`        | Write  | Creates a draft from custom `lineItems`, time entries (`entryIds` or time filters), billable expenses (`expenseIds`), or time + expenses together.                                                                                                                                                                                                                                                                                   |
| `update_invoice_draft` | Write  | Updates a draft at `expectedRevision`. Supports subset-only `expenseIds` to release claimed expenses. Issued invoices are locked.                                                                                                                                                                                                                                                                                                    |

The client, project, and service lists hide archived records by default. Set `includeArchived` to `true` to include them.

All updates and deletes require `id` and the current `revision` as `expectedRevision`. Send only the fields you want to change. If the revision is stale, read the latest record and reconcile changes before retrying.

For safe retries, supply a new UUID as `requestId` on every write (`log_time`, `update_time`, `log_expense`, `update_expense`, `remove_expense`, `draft_estimate`, `draft_invoice`, `update_invoice_draft`). WaveBook fingerprints the raw tool arguments before resolving mutable defaults (`today`, billing defaults, or filtered time entries). Repeating the same `requestId` with identical arguments replays the operation without repeating it and returns the record's current state (or a not-found error if it was later deleted); reusing a `requestId` with different arguments returns a conflict error.

## Log and find time

Use IDs from the client, project, and service lists. All fields on `log_time` are optional. The date defaults to today in the workspace time zone. Client time defaults to billable; internal time defaults to non-billable. Supply whole minutes starting at zero or omit `minutes` for blank hours. To clear hours with `update_time`, pass `null` or `""`.

Use these optional filters with `list_time` (totals cover matching entries only):

- Set inclusive `from` and `to` dates in `YYYY-MM-DD`, or use `month` in `YYYY-MM`.
- Omit `clientId` for all entries. Use `null` for internal time or a client ID for one client.
- Set `status` to `all`, `unbilled`, `billed`, or `non-billable`. Time claimed by a draft counts as billed.

## Log and manage expenses

Supply either `amountCents` (tax-inclusive, positive integer cents) or `mileage` (`distanceHundredths`, `unit`, `rateMills` in tenths of a cent, e.g., `725` for `$0.725/mi`). Mileage expenses compute `amountCents = round(distanceHundredths * rateMills / 1000)` and require zero tax.

```json
{
  "requestId": "9a1c3f10-4b28-4c51-b952-2cf3b09c6d71",
  "clientId": "northstar_id",
  "date": "2026-12-23",
  "vendor": "Onsite client visit",
  "category": "Mileage",
  "mileage": { "distanceHundredths": 12000, "unit": "mi", "rateMills": 725 },
  "billable": true
}
```

Negative amounts and vendor refunds are deferred and rejected (`amountCents > 0`). On claimed expenses, billing fields (`amountCents`, `taxCents`, `mileage`, `currency`, `clientId`, `projectId`, `billable`) are locked while `date`, `vendor`, `category`, `description`, and `receiptRef` stay editable. On `list_expenses`, `totalsByCurrency` always aggregates the full filtered set while `expenses` is bounded by `limit` (default `100`, max `500`) and `offset` (default `0`).

## Draft and inspect invoices

Review unbilled time with `list_time` and billable expenses with `list_expenses` (`status: "unbilled"`) first.

- Custom lines: supply `lineItems` without time or expense options.
- Expenses only: supply `clientId` and `expenseIds` without `entryIds`, time filters, `format`, or `explicitRateCents`. WaveBook does not auto-claim unbilled time when `expenseIds` is supplied alone.
- Time and expenses together: supply `clientId`, `expenseIds`, and either `entryIds` or time filters (`from`, `to`, `projectIds`).
- Time only: supply `clientId` with `entryIds`, time filters, or neither (which claims all eligible unbilled client time).

When invoicing time, use `format` set to `detailed` (one line per entry), `grouped` (one per project and service, the default), or `simple` (one per project), and optional `explicitRateCents` to override hourly rates. Billable expense lines default to `taxable: false` so tax-inclusive reimbursements are not taxed a second time when an invoice has tax configured. Each line item supports an optional `taxable` boolean.

Sending `lineItems` on `update_invoice_draft` replaces the line list; when the draft has claimed expenses, keep the `id` of each retained expense line (from `get_invoice`) or release that expense in `expenseIds` in the same call. Passing a subset `expenseIds` without `lineItems` automatically removes the released expense lines.

To filter `list_invoices`, set `status` to `all`, `draft`, `issued`, `sent`, `partial` (includes overdue partial invoices), `overdue`, `outstanding`, or `paid`. Draft summaries report `balanceDueCents: 0`.

## Draft an estimate

Use `draft_estimate` with `clientId` (or `null` with `billTo`), required `lineItems`, and optional `validUntil` (`YYYY-MM-DD`, defaulting to the business estimate validity window). WaveBook creates a draft only; sending and share links stay owner actions in the UI.

## Read business reports

Use `get_report_summary` with any report `kind`, optional inclusive `from`/`to` dates (`""` for open bounds; omit both for the default period), `currency`, `clientId` (including `"internal"` or `"overhead"`), `status` (valid invoice status enum), `billingStatus`, `category`, `compare: "prior"` (for `profit-and-loss`), `q` search text, `includeRows` (default `true`), and `maxRows` (default `200`, max `1000`). Profit & Loss is cash-basis gross (including tax) with calculated mileage reported on its own `Mileage *` row.

## Verify a local connection

Run the [SDK smoke test](../scripts/local-smoke.mjs) against a disposable test Worker. It creates fixture data and issues one invoice through the owner API. The script checks the test workspace flag before setup.

With the standard local origin configured in `.dev.vars`, start the Worker with `WAVEBOOK_TEST=$(node -p 'crypto.randomUUID()') npm run dev`. In another terminal, run `node scripts/local-smoke.mjs`. Set `PORT` or `ORIGIN` for another local address. The address must match `WAVEBOOK_ORIGIN`.
