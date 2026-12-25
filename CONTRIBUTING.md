# Contribute to WaveBook

Use Node.js 24.13+ (or 26) and npm. Run `npm ci` in the repository root. Start the local Worker with `npm run dev` and follow the [first-run instructions](README.md#run-locally).

## Check your changes

```sh
npm run format:check
npm run lint
npm run check
npm test
npm run build
npx playwright install chromium
npm run verify
```

If Chromium is already installed, skip the browser download and set `CHROMIUM_PATH` to its executable. On Linux, for example, run `CHROMIUM_PATH=/usr/bin/chromium npm run verify`.

- `npm run format:check` checks formatting with Oxfmt. Run `npm run format` to apply it.
- `npm run lint` runs Oxlint with TypeScript and React rules. Use `npm run lint:fix` to apply safe fixes.
- `npm run check` checks TypeScript.
- `npm test` runs the SQLite store, time, expense, mileage, invoice, estimate, recurring, reminder, email, report, ZIP, and PDF unit tests.
- `npm run build` builds the production Worker and browser assets. Run `npm run preview` to inspect a built copy locally.
- `npm run verify` runs isolated temporary Workers on a free loopback port. It exercises owner setup, OAuth consent scopes, MCP v1/v2 tools, time tracking, expenses and mileage, invoices and partial payments, estimates (`/e/:token`), recurring schedules, public links (`/i/:token`, `/c/:token`), all eight business reports, CSV/PDF/ZIP exports, Backup v7 restore, password recovery, and opt-in mock Resend email and reminder flows.

To check the Worker package without deploying it, run `npx cf build && npx cf deploy --prebuilt --dry-run`.

## Submit a change

1. Write a test for the behavior you are changing. See [the architecture notes](docs/architecture.md) for the data model and invoice invariants.
2. Run the checks above. If you changed invoice or report rendering, inspect both the rendered PDF and signed-out views.
3. Use fictional data in screenshots and examples. Keep login details, share URLs, backups, and local Cloudflare state out of Git.
4. Describe the user-visible change and how you verified it in your pull request. Include a current screenshot for UI changes.
