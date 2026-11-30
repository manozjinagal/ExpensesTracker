# Connect Expensify to your Google Sheet

Once connected, every expense you add in Expensify is written to your **Monthly Expenses** sheet, and everything in the sheet, including your full history, shows up in the app and its Charts. This takes about 5 minutes, once.

> Use a computer if you can. On a phone, open Chrome, tap **⋮**, and tick **Desktop site** before step 1.

## 1. Create the script

1. Go to **[script.google.com](https://script.google.com/home)** and sign in with the Google account that owns the sheet.
2. Click **New project**. Rename it (top left) to `Expensify sync`.
3. Delete the sample code in `Code.gs`, then copy **all** of [`apps-script/Code.gs`](apps-script/Code.gs) (open it → **Raw** → select all → copy) and paste it in.
4. Click **💾 Save**.

The script already points to your sheet (`SHEET_ID` at the top).

## 2. Deploy it as a web app

1. Click **Deploy → New deployment**.
2. Click the ⚙ next to "Select type" and choose **Web app**.
3. Set **Execute as: Me** and **Who has access: Anyone**.
4. Click **Deploy**, then **Authorize access** and pick your account.
5. Google shows **"Google hasn't verified this app"**, because it's your own script, not a published app. Click **Advanced → Go to Expensify sync (unsafe) → Allow**.
6. Copy the **Web app URL** (it ends in `/exec`).

## 3. Connect the app

In Expensify, tap the **Connect sheet** pill at the top, paste the URL, and tap **Connect**.

## How it works

- **Adding** an expense writes it into that month's tab: Bank / UPI in columns A–D, Credit card in E–H, the same as typing it yourself. The sheet's Transactions, Dashboard and Month by month update as usual.
- **New month:** the first December entry creates the `December'26` tab for you, following the steps in your *Linked tabs* sheet (copy of the latest month, entries cleared, income carried over, row added to Linked tabs).
- **Income** saved in the app goes to *Month by month* and the month tab's C2.
- **Deleting** in the app clears that row in the month tab. Older months (in *History*) can only be edited in the sheet.
- **Offline:** changes wait on the phone (the pill shows "pending") and sync when you're back online.
- **Edits made directly in the sheet** show up in the app on the next sync (opening the app, or tapping ↻).

## Security

The web app answers only to the phone it is paired with. The first phone that connects gets a secret key, and every request without it is refused. Keep the URL private anyway.

**New phone?** In the script editor, choose `resetPairing` in the function dropdown, click **Run**, then connect from the new phone.

**Updated the script?** Use **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. The URL stays the same.
