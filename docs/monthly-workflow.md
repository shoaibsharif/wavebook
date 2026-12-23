# Send a monthly work log and invoice it later

Follow this example with a test client. You will save a private report, export it, and prepare an invoice for the same work. [Run WaveBook locally](../README.md#run-locally) first.

## Add completed work

1. In **Clients**, select **Add client**. On an empty tracker, choose **Add your first client**.
2. Enter `Northstar` as the client, `100` as the hourly rate, and `USD` as the currency. Add `Storefront` under **Projects, one per line**. Save the client.
3. Open **Time tracking**. Choose Northstar and check the date. For this example, open **Add column** and select **Show** next to **Pull requests**.
4. Enter `Improve checkout on mobile` and `6.5` hours. Paste both links into **Pull requests**.

   ```text
   https://github.com/example/shop/pull/50 https://github.com/example/shop/pull/51
   ```

5. Select **Add project & note**. Choose Storefront. Put internal context in the private note.
6. Select **Log hours**. The row shows two PRs and 6.5 hours. Add another task in the same month for 5 hours. The total should read 11.5.

To log work from the keyboard, press Tab to move from **Description** to **Client**, **Date**, **Hours**, then **Log hours**. Use Enter to open the client list or calendar, the arrow keys to move, and Enter to select. Escape closes the picker. Press Enter in **Hours** to save and return to **Description**.

**Pull requests** is an optional built-in column. Showing it adds a field between **Date** and **Hours**. Hide it from its header or **Add column**. WaveBook remembers the choice in this browser and keeps all saved links, including those logged through MCP.

For the second task, you can also [connect an MCP assistant](mcp.md) and ask it to log 300 minutes. Use one entry method per task to avoid duplicates.

## Add a column

1. Select **Add column**. Enter `Ticket`, keep **Text** selected, and confirm.
2. Click the empty cell next to the checkout task. Type `NS-284` and press Enter.
3. Open the column header to rename, move, or archive it. To bring an archived column back, choose **Add column**, then **Restore**.

Custom columns belong to the workspace. A new report starts with custom columns unchecked. Connected assistants can read custom fields, even when those fields are hidden from client reports. Keep private information in the dedicated note field.

## Choose what to send

Open **Share & export**. New reports start with **Work item**, **Hours**, and **Date**. For this example, clear **Date** and select **Ticket**. Leave **Pull requests** unchecked to keep links and the PR count out of the report. Clear **Hours** to remove both the hours column and its total.

| What you need                  | What to select                                            | What WaveBook keeps                  |
| ------------------------------ | --------------------------------------------------------- | ------------------------------------ |
| A single file                  | **Download PDF** or **Export CSV** on the initial preview | The live entries only                |
| A report you can invoice later | **Save version**, then download the file                  | A private copy with a version number |
| A link for your client         | **Publish link**, then **Copy link**                      | A saved version with an active link  |

For this walkthrough, choose **Save version**. Check that the report says **Private version. No active link.** Choose **Download PDF**. You can send the file yourself.

![Private work log version 1 with the New link and Create invoice buttons](saved-work-log.png)

The screenshot shows the [full demo month](demo.md), which includes four more tasks. Your two-entry example totals 11.5 hours.

## Create the invoice

1. Go to **Reports**. Find the correct client, month, and version. Choose **Create invoice**.
2. Fill in **Bill from** and any payment terms. At $100 per hour, the two tasks total $1,150. If you hid the hours, the saved minutes still determine the amount.
3. Choose whether to show hours and rate on the invoice. Select **Create draft**.
4. Check **Append this work log to the PDF**. Select **Preview draft PDF** and inspect both pages.

   A draft reserves the entries. To change the terms or release the entries, choose **Discard draft**. Issuing a draft assigns its number and locks the amount. The app sends no email.

5. When the draft is correct, choose **Issue invoice** and confirm. Select **Download PDF**. Find the invoice again under **Invoices**.

## Share or correct a saved report

- To share a private version, open **Reports**, choose **View work log**, then **New link**. Copy the link before you reload. Use a reachable HTTPS installation to share outside your computer.
- To replace a lost link, select **Replace link**. The old address stops working. **Revoke link** stops access without creating a replacement. Downloaded files remain with the recipient.
- To send a smaller file, uncheck columns on the saved report. These choices affect that download only. Existing links and invoice attachments use the saved columns.
- To correct the report, edit the tracker and save a new version. Revoke the old link separately if needed. A later version cannot bill entries already reserved or invoiced.
- If the tracker changed, review the version before billing. WaveBook asks for confirmation to bill the saved hours. If an entry was deleted, save a corrected version first.
