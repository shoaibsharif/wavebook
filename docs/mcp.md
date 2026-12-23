# Connect an MCP assistant

WaveBook exposes a Model Context Protocol server over Streamable HTTP. Use a client that supports OAuth, dynamic client registration, and PKCE.

## Authorize a connection

1. Sign in to WaveBook. Open **Settings** and copy the address under **Connected apps**.
2. In your assistant, add a remote MCP server named `wavebook`. Paste the address as the server URL. Choose OAuth if the client asks for an authentication method.
3. Start the connection. In the browser, verify the callback address belongs to the client you opened.
4. For read-only access, clear **Allow adding and editing work**. Select **Allow access**.
5. In **Settings**, check the new app and its permission level. Select **Disconnect** to revoke access.

Use `http://127.0.0.1:5173/api/mcp` when the client runs on the same computer as the local app. A hosted assistant needs a reachable URL such as `https://work.example.com/api/mcp`. The setup key and owner password belong in WaveBook only.

## Try an entry

Create a client named Northstar in WaveBook. With write access enabled, try the following request in your assistant.

> Log 5 hours for Northstar today for "Add saved searches". Check for an existing entry first. Show me the updated monthly total.

Open **Time tracking** and select Northstar. The tracker checks for changes when the window regains focus and every 20 seconds while the dashboard is active. Reopen the preview if the work log changes during export.

## Tool reference

| Tool           | Scope                        | Result                                                              |
| -------------- | ---------------------------- | ------------------------------------------------------------------- |
| `list_clients` | `work:read`                  | Client IDs, names, and project names                                |
| `list_columns` | `work:read`                  | Active custom column IDs, labels, and types                         |
| `list_work`    | `work:read`                  | Entries and total minutes for a `clientId` and `month` in `YYYY-MM` |
| `log_work`     | `work:read` and `work:write` | Saved entry ID, revision, and monthly total in minutes              |
| `update_work`  | `work:read` and `work:write` | Entry ID, new revision, and updated monthly total in minutes        |

The first two tools take no arguments. Read access covers every client, including custom values excluded from reports. Each entry's private note stays out of MCP. A grant with `offline_access` allows token refresh. No tool can publish a report, create an invoice, or delete an entry.

### Add work

This example shows the arguments for `log_work`. Replace the sample client ID and field key with values returned by `list_clients` and `list_columns`. Omit `fields` if you have no custom columns.

```json
{
  "requestId": "2cd82efa-a0d0-47fb-8c1d-a82a733e6a95",
  "clientId": "northstar_id",
  "date": "2026-12-23",
  "description": "Improve checkout on mobile",
  "minutes": 390,
  "prs": ["https://github.com/example/shop/pull/50", "https://github.com/example/shop/pull/51"],
  "fields": { "ticket_column_id": "NS-284" }
}
```

- Supply a new UUID as `requestId` for each distinct write. Retry an interrupted request with the same arguments and ID. Reusing the ID with different data fails.
- Use a calendar date in `YYYY-MM-DD` and a positive whole number of minutes. For example, 6.5 hours is 390 minutes.
- Optional `project` must match a project name on the client. Optional `prs` accepts up to 50 HTTPS URLs.
- Optional `fields` uses column IDs as keys. Send values as strings, including numbers such as `"3.5"`. Link columns require HTTPS.

### Edit work

1. Call `list_work` with the client ID and month.
2. Copy the entry's current values, including the PR links and active custom fields you want to keep.
3. Call `update_work` with those values, your changes, the entry `id`, its current `revision` as `expectedRevision`, and a new `requestId`. Omit the original `revision` property.

The update replaces the entry. Missing optional values clear the corresponding active fields. WaveBook preserves the private note and archived values. If the revision is stale, read the latest row and reconcile the edits before submitting a new request.

## Troubleshoot a connection

| Symptom                                   | What to check                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| Only three tools appear                   | Check for read-only access in **Settings**. Disconnect and authorize again to grant writes. |
| Authorization redirects to the wrong host | Compare `WAVEBOOK_ORIGIN` with the browser's exact scheme, hostname, and port.              |
| A remote client cannot reach the server   | Use the deployed HTTPS URL. A loopback address points to the client machine.                |
| The token stops working                   | Check that the grant still exists. Reconnect after restoring a backup.                      |

The [integration test](../scripts/local-smoke.mjs) uses the official TypeScript MCP SDK to verify discovery, token refresh, edits, and retries.
