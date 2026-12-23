# WaveBook

WaveBook is a self-hosted work log for freelancers. Log completed hours in the app or through an MCP assistant. Send a monthly report with the columns your client needs. If they request an invoice later, bill the exact version they received.

[Download the Cap demo (MP4, 1:08)](https://raw.githubusercontent.com/shoaibsharif/wavebook/main/docs/wavebook-demo.mp4) · [Try the walkthrough](docs/monthly-workflow.md) · [Connect an assistant](docs/mcp.md) · [Self-host on Cloudflare](docs/self-hosting.md)

![December work log for Northstar showing work items, hours, and dates, with 23.5 hours in total](docs/time-tracking.png)

## Run locally

Use Node.js 26 and npm. Local development runs on your computer without a Cloudflare account.

```sh
git clone https://github.com/shoaibsharif/wavebook.git
cd wavebook
npm ci
npm run dev
```

1. Open [WaveBook](http://127.0.0.1:5173). The default setup also redirects `http://localhost:5173` to this address.
2. Copy the value of `WAVEBOOK_SETUP_KEY` from the generated `.dev.vars` into **Setup key**.
3. Create your owner account. Save your password in a password manager. You can change it in **Settings** or [recover access with a one-time key](docs/self-hosting.md#change-or-reset-the-owner-password).
4. Select **Add your first client**. Enter a name and an optional hourly rate.
5. Describe a task, check the client and date, enter hours such as `1.5`, and select **Log hours**.

For code reviews, choose **Add column → Pull requests → Show**. You can paste several links per entry. Hiding the column preserves those links. Include them in a client report by selecting **Pull requests** under **Share & export**.

Keep `.dev.vars` and `.cloudflare/state/` private. [Download a backup](docs/self-hosting.md#back-up-and-restore) before you move or clear the local database.

## Send the work log

Open **Share & export**. In this example, the client sees ticket numbers and hours. The pull requests stay in the tracker.

![The report preview shows Work item, Hours, and Ticket, with Pull requests, Date, and Project unchecked](docs/share-export.png)

Choose **Save version** to keep a private copy you can invoice later. Download a PDF or CSV from that version. For online sharing, choose **Publish link** on the preview or **New link** on a saved report. Anyone with the link can view the report.

[Sample work log PDF](docs/example-work-log.pdf) · [Mobile view](docs/mobile.png) · [How versioning works](docs/architecture.md)

## Invoice a saved version

In **Reports**, choose **Create invoice** for the month and version you sent. Review the rate, create a draft, then issue the invoice. You can append the work log to the same PDF without making it public.

![Issued invoice INV-0001 for $2,350 with the matching work log selected for attachment](docs/invoice.png)

[Sample invoice with its work log](docs/example-invoice.pdf) · [Demo video and chapters](docs/demo.md)

## Scope and development

WaveBook supports one owner per installation. A TanStack Start app runs on a Cloudflare Worker with a SQLite-backed Durable Object. Better Auth handles sign-in and MCP authorization. The browser creates PDFs and CSVs.

Invoices use one hourly rate and currencies with two decimal places. WaveBook leaves email delivery, tax calculations, credits, and payments to you.

Run `npm run lint` for Oxlint and `npm run format` for Oxfmt.

Read the [architecture notes](docs/architecture.md) and [contribution guide](CONTRIBUTING.md) for the data model, tests, and browser checks.

## License

WaveBook is an independent implementation inspired by [Freshbos](https://github.com/wesbos/freshbos). The application uses the [MIT license](LICENSE). The bundled Noto Sans files use the [SIL Open Font License](public/fonts/OFL.txt).
