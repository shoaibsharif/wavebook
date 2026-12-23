# Contribute to WaveBook

Use Node.js 26 and npm. Run `npm ci` in the repository root. Start the local Worker with `npm run dev` and follow the [first-run instructions](README.md#run-locally).

## Check your changes

Stop the local server before you run browser verification. The development server, preview, and verification all use port 5173.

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
- `npm test` runs the SQLite store and document tests.
- `npm run build` builds the Worker and browser assets. Inspect the result with `npm run preview`.
- `npm run verify` creates two test workspaces. It exercises owner setup, OAuth scopes, MCP writes, reports, downloads, invoice reservations, link revocation, and backup recovery. The output includes a temporary directory with example files and screenshots.

To check the Worker package without deploying it, run `npx cf deploy --prebuilt --dry-run` after the build.

## Submit a change

1. Write a test for the behavior you are changing. See [the architecture notes](docs/architecture.md) for the boundaries between live entries, saved reports, and invoices.
2. Run the checks above. If you changed report columns, inspect the downloaded files and a signed-out view of the report.
3. Use fictional data in screenshots and examples. Keep login details, share URLs, backups, and local Cloudflare state out of Git.
4. Describe the user-visible change and how you verified it in your pull request. Include a current screenshot for UI changes.
