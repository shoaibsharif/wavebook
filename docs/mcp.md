# Connect an MCP assistant

WaveBook serves the Model Context Protocol over Streamable HTTP at `/api/mcp`. Choose a client that supports OAuth, dynamic client registration, and PKCE.

## Authorize a connection

1. Sign in to WaveBook. In **Settings**, copy the server URL under **Connected apps**.
2. Add a remote MCP server named `wavebook` in your assistant. Paste the URL and choose OAuth.
3. Start the connection. Check that the callback address belongs to your assistant.
4. For read-only access, clear **Allow adding and editing work** if it appears. Select **Allow access**.
5. Check the permission level in **Settings**. Select **Disconnect** to revoke access.

Use `http://127.0.0.1:5173/api/mcp` for a client on the same computer as the local app. A hosted client needs a reachable HTTPS URL. Keep your setup key and owner password in WaveBook.

## Tool reference

The `work:read` scope covers the entire workspace, including time notes, client billing details, invoices, and the billing profile. Both the grant and the access token must also include `work:write` for the four write tools to appear. The `offline_access` scope allows token refresh.

Only the owner can issue invoices, mark them paid, create public links, or delete time entries in the WaveBook UI.

| Tool                   | Access | Arguments and result                                                                                                                                                                           |
| ---------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_clients`         | Read   | Returns `clients` with contact details, rates, currencies, and payment terms.                                                                                                                  |
| `list_projects`        | Read   | Returns `projects` with billing methods, rates, and optional budgets (`budgetValue` is minutes for `hours`, cents for `amount`, `0` for `none`). Filter by `clientId`.                         |
| `list_services`        | Read   | Returns `services` with rates and billable defaults.                                                                                                                                           |
| `list_time`            | Read   | Returns `entries`, `totalMinutes`, and `unbilledMinutes` for the selected dates, client, and status.                                                                                           |
| `list_invoices`        | Read   | Returns `invoices` with dates, amounts, `paidTotalCents`, `balanceDueCents` (`0` for drafts), `paymentCount`, status, link availability, and entry counts. Filter by `clientId` and `status`.  |
| `get_invoice`          | Read   | Pass `id` for the invoice, resolved design, totals, payments ledger, paid/balance totals, derived `paymentNote` (latest non-empty note, when present), display status, and claimed `entryIds`. |
| `get_billing_profile`  | Read   | Returns the saved billing defaults. The profile and invoice design expose `hasLogo` and omit the image data.                                                                                   |
| `log_time`             | Write  | Creates an entry and returns its ID, revision, and saved fields.                                                                                                                               |
| `update_time`          | Write  | Updates an unclaimed entry and returns its new revision and saved fields.                                                                                                                      |
| `draft_invoice`        | Write  | Creates a draft from time entries or custom lines. Returns a summary with the revision, amount, due date, and claimed entry IDs.                                                               |
| `update_invoice_draft` | Write  | Updates a draft and returns its new summary. Issued invoices are locked.                                                                                                                       |

The client, project, and service lists hide archived records by default. Set `includeArchived` to `true` to include them.

Both updates require `id` and the current `revision` as `expectedRevision`. Send only the fields you want to change. If the revision is stale, read the latest record and reconcile changes before retrying.

For safe retries, supply a new UUID as `requestId` on each write. If a response is lost, repeat the same arguments and ID. Without a request ID, WaveBook treats each call as a new write.

## Log and find time

Use IDs from the client, project, and service lists. This `log_time` example records 90 minutes.

```json
{
  "requestId": "2cd82efa-a0d0-47fb-8c1d-a82a733e6a95",
  "clientId": "northstar_id",
  "projectId": "checkout_id",
  "serviceId": "design_id",
  "date": "2026-12-23",
  "minutes": 90,
  "note": "Review checkout on mobile"
}
```

All fields are optional. The date defaults to today in the workspace time zone. Client time defaults to billable. Internal time defaults to non-billable. Supply whole minutes starting at zero or omit `minutes` for blank hours. To clear hours with `update_time`, pass `null` or `""`.

Use these optional filters with `list_time`. Totals cover only matching entries.

- Set inclusive `from` and `to` dates in `YYYY-MM-DD`, or use `month` in `YYYY-MM`.
- Omit `clientId` for all entries. Use `null` for internal time or a client ID for one client.
- Set `status` to `all`, `unbilled`, `billed`, or `non-billable`. Time claimed by a draft counts as billed.

## Draft an invoice

Review unbilled time with `list_time` first. This `draft_invoice` example groups a project's December time by project and service.

```json
{
  "requestId": "4b985a73-61b4-416f-8705-3dbe76553aea",
  "clientId": "northstar_id",
  "from": "2026-12-01",
  "to": "2026-12-31",
  "projectIds": ["checkout_id"],
  "format": "grouped",
  "poNumber": "PO-6231"
}
```

For exact selection, replace the date and project filters with `entryIds`. Without either selection, the draft claims all unbilled, billable entries with positive minutes for that client. Claimed entries cannot be edited or invoiced again while the claim exists.

Use `detailed` for one line per entry, `grouped` for one per project and service, or `simple` for one per project. The default is `grouped`. Set `explicitRateCents` to override the hourly rate.

For a standalone draft, omit all time options. Supply a client ID or use `null` with a custom recipient.

```json
{
  "clientId": null,
  "billTo": "Northstar\nbilling@example.org",
  "currency": "USD",
  "lineItems": [{ "title": "Workshop", "quantity": 2, "unit": "days", "rateCents": 50000 }],
  "discount": { "type": "percent", "value": 10 },
  "tax": { "label": "Sales tax", "rate": 5 }
}
```

Rates and fixed discounts use cents. Percentage discounts and tax rates use percentage points. Each line requires `title`, `quantity`, and `rateCents`. You can also supply `id`, `description`, and `unit`.

WaveBook fills in the sender, recipient, payment terms, and design from the billing profile and client. Both draft tools accept overrides for `business`, `billTo`, `details`, `notes`, `footer`, `title`, `subtitle`, `customNumber`, `poNumber`, `issueDate`, `dueDate`, `currency`, `showHours`, `showUnit`, `template`, `font`, `accent`, `headerStyle`, `discount`, and `tax`. Sending `lineItems` on an update replaces the entire list and preserves existing time claims.

Use `get_invoice` to review totals and payments. To filter `list_invoices`, use `all`, `draft`, `issued`, `sent`, `partial` (includes overdue partial invoices), `overdue`, `outstanding`, or `paid`. Draft summaries report `balanceDueCents: 0`.

## Verify a local connection

Run the [SDK smoke test](../scripts/local-smoke.mjs) against a disposable test Worker. It creates fixture data and issues one invoice through the owner API. The script checks the test workspace flag before setup.

With the standard local origin configured in `.dev.vars`, start the Worker with `WAVEBOOK_TEST=$(node -p 'crypto.randomUUID()') npm run dev`. In another terminal, run `node scripts/local-smoke.mjs`. Set `PORT` or `ORIGIN` for another local address. The address must match `WAVEBOOK_ORIGIN`.
