# How WaveBook keeps reports and invoices in sync

A live work log changes throughout the month. A client report needs to stay the same after you send it. WaveBook keeps those records separate so that edits never silently change an invoice.

## One workspace per installation

[The Worker](../src/server.ts) routes pages to TanStack Start. API and OAuth discovery requests go to the installation's [WorkspaceObject](../src/server/workspace.ts). The object owns a SQLite database with business records and Better Auth tables.

Owner setup requires a separate setup key. After the first owner exists, the setup endpoint rejects a second account. The browser uses a session cookie. MCP clients use OAuth with PKCE, explicit consent, and a token for the MCP resource. The server checks the saved grant on each MCP request.

## Navigation and access

TanStack Start builds the [file routes](../src/routes). The [workspace layout](../src/routes/_workspace.tsx) checks the session before loading private data in the browser. It stays mounted across `/clients`, `/time-tracking`, `/reports`, `/invoices`, and `/settings`. The Durable Object checks access on every private API request.

Time tracking and `/reports/new` use the `clientId` and `month` search parameters. A saved version has a stable owner URL at `/reports/$reportId`. Only a published link at `/s/$token` opens a report without signing in. That route fetches the selected report alone and checks its availability when the browser tab becomes visible. The OAuth flow uses a separate `/connect` route.

[UI SDK](https://ui-sdk.dev/docs/react) provides the form controls, dialogs, menus, and popovers. TanStack Router links handle navigation. Existing bookmarks such as `/#invoices` redirect to their page paths.

## Two ways to write the same entry

The browser sends commands to `/api/run`. The [MCP tools](../src/server/mcp.ts) translate tool arguments into the same work commands. A work entry has a client, date, description, and an integer duration in minutes. PR links and custom field values refer to the entry by ID.

The [store](../src/server/store.ts) applies each command in a synchronous transaction. A receipt records the request ID, a fingerprint of the action, and the result ID. Retrying the same command returns the original ID. A different command cannot reuse that request ID.

Edits carry the revision the writer last read. A stale revision fails, so an assistant cannot silently overwrite a more recent edit in the browser.

## What a saved version contains

The browser preview and server both use the [report projection](../src/lib/report.ts). Saving checks the workspace revision against the preview, then writes two records together.

| Record     | Contents                                                          | Who uses it                                          |
| ---------- | ----------------------------------------------------------------- | ---------------------------------------------------- |
| Report     | Client, month, version, selected columns and rows, visible totals | The owner, downloads, and anyone with an active link |
| Entry list | Entry IDs, revisions, and original minutes                        | The owner workspace for billing and change detection |

**Save version** creates both records. **Publish link** also creates a random link. Only a digest of the token goes into the link table. Replacing the link invalidates the old address. The public endpoint returns only the saved report.

Hiding **Hours** removes the total from the report. The private entry list still carries the minutes needed for an invoice. Hiding **Pull requests** removes the URLs and count. The dedicated note field never enters the report.

## Invoice lifecycle

A draft links to one saved version and reserves its entries. Each entry can belong to only one invoice. The store checks all entries before it creates the draft. Discarding a draft releases those reservations. Issuing the invoice assigns the next number, records the date, and locks it.

The amount uses total minutes times the hourly rate in cents, divided by 60 and rounded once. The [document code](../src/lib/documents/) creates files in the browser. Appended reports come from the saved version. An optional report link must resolve to the matching report before download.

## Limits

WaveBook loads the business history for workspace reads and stores a copy of each saved report. This design targets one owner with a modest history. It has no team roles, background email service, or payment processing. The [backup guide](self-hosting.md#back-up-and-restore) describes how to move the business data to another installation.
