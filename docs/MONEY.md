# Money: UPI and bank spending, sorted by category

Stashr reads your Federal Bank messages (Android app), sorts every payment into a category (Meta Ads, Food, Groceries…), keeps it, and
shows it month by month on the website (Money) and in the Android app (Settings → Money).

## Where the entries are kept (you choose, on the Money page → Storage)
| | **Stashr storage** (default) | **My Google Sheet only** |
|---|---|---|
| Where | Stashr's database, **each entry encrypted** with your account's own key (the same envelope encryption as the vault). The database can read only the month, the date, the status and a keyed hash of the reference (to skip duplicates). Merchant, amount, reference, balance and category are inside the encrypted part | Only your own Google Sheet. Stashr's database keeps none of the entries |
| Google setup | **None needed.** A sheet is an optional copy | Needed (below) |
| 4-month rule | Each entry is **deleted by the database 120 days after its date** | Rows older than 120 days are **moved** (not deleted) to the sheet's `Archive` tab |
| Sheet | Optional **copy**: new entries, category changes and deletions are also written to your sheet in the background; if Google is down the entry is still saved and the page shows "last N writes to your sheet failed"; *Send the last 4 months to the sheet now* catches up | The sheet is the store |

Switching never moves entries by itself; each place keeps what it has (the page explains this when you switch). In both modes the settings
document holds no transaction data: it has the storage choice, the optional sheet link, your own category rules, the start date, your
account's last digits and when the last message was handled.

## Google Sheet (optional copy, or the only store) — one-time setup (about 10 minutes)
1. **Google Cloud** (console.cloud.google.com): make a project (or use one), *APIs & Services → Library → Google Sheets API → Enable*.
2. *IAM & Admin → Service Accounts → Create*. Name it e.g. `stashr-money`. Open it → *Keys → Add key → JSON* → a file downloads.
3. Put that JSON on **both Render servers** (g305 and xxdr) as the environment variable `GOOGLE_SHEETS_SA_JSON` (paste the JSON, or its
   base64: `base64 -w0 key.json`). Redeploy. Never put this file in git.
4. Make a new Google Sheet. **Share** it with the service account's e-mail (`…@….iam.gserviceaccount.com`) as **Editor**.
5. Stashr website → **Money → Storage**: paste the sheet link, Save (in Stashr-storage mode this is the optional copy; choose *My Google Sheet only* to make
   it the store). Stashr creates the tabs `Transactions`, `Archive` and `Summary` (a ready month × category table built with formulas).
   Without steps 1–5 everything else still works in Stashr storage.
6. Choose **how far back to read your SMS — once**. After that the option disappears; new messages are read from then on.
7. Android app: Money → allow SMS access. On a sideloaded app Android 13+ may first need *Settings → Apps → Stashr → ⋮ → Allow restricted
   settings*, then allow SMS. Tap *Sync now*. From then on the app syncs in the background (about every 15–30 minutes, and whenever you open it).

## What goes in the sheet
Date, Time, Amount, Type (Debit/Credit), Merchant, **Category**, Account (X9229), Method (UPI/ATM/…), **Reference**, Balance, Source (SMS or
Statement), **Status**, Note, Month, SMS received, Flags. The `Summary` tab shows spending per month and category.

## Categories
Built in: Meta Ads, Food, Groceries, Travel, Shopping, Bills & Recharge, Subscriptions, Health, Education, Rent & Home, Investments,
Transfers, Cash, Salary & Income, Other, Uncategorized. "Meta Verifie" (how Federal Bank shortens Meta's name) is Meta Ads. Change a category
once (website or app) with *Remember for this merchant* and every later payment to it is sorted the same way, and the old ones too.

## No fake entries: flagging
Each message is checked. A doubtful one is written as **Flagged**, kept out of the totals, and shown under *Needs checking* with the reasons:
it came from a phone number instead of the bank's sender name; no date or no 12-digit UPI reference; an account that is not yours; a future
date; the arrival time disagrees with the date in the text; an amount over the UPI limit; or the **balance does not follow the previous
transaction** (a message may be missing). You can mark it *genuine* or *delete* it, or let the next statement decide.

## Check with your bank statement (any time, e.g. month end)
Download the statement from Federal net banking as **Excel or CSV** (a PDF is read too, see below) and upload it on Money (a locked Excel file asks for its password). Every line is matched by
reference (else amount and day): **Verified**, **Mismatch** (amount differs), lines the sheet missed are **added** (Source: Statement), sheet rows inside
the statement's dates that the bank does not show are **Not in statement**, and the statement's own running balance is checked for breaks.
A flagged row that the statement confirms becomes Verified.

**PDF statements.** The PDF that net banking e-mails (locked with a password or not) can be uploaded directly. Stashr opens the password (RC4 and
AES locks, the ones banks use), reads the text of every page with its position, finds the table header (a line with Date, Balance and
Withdrawals/Deposits) and puts each piece of text into its column; a narration that wraps onto several lines is joined, repeated headers and
page numbers are dropped. Because reading text out of a PDF can go wrong for an unusual layout, the statement's own **running balance is
checked first**: if the lines do not add up (more than 2% do not follow from the line above) the PDF is refused with that reason, and nothing is
changed. A scanned PDF (a picture, no text) cannot be read, and a PDF whose layout is very unusual may be refused: download the Excel or CSV
instead. The password is used once in memory and never stored.

**Locked statements.** An Excel file protected with a password (File > Info > Protect Workbook, or one the bank sends locked) is opened by
asking for its password on the Money page: pick the file, type the password, *Unlock and check*. A wrong password says so and lets you try
again. The password is sent once (in a request header, never the address), used to open the file in memory and is **not stored or logged**.
Both Excel lock types are supported (Excel 2010 and newer "Agile", and the Excel 2007 / LibreOffice "Standard"). A locked **PDF** still
cannot be read: download the Excel or CSV version.

**Month to match.** Before uploading, choose *Month to match* (the last 7 months) to use only that month's lines of the statement: only that
month's entries are checked and corrected, and a statement with nothing in that month is explained instead of silently doing nothing.
*Whole statement* (the default) uses every line, as before.

## Search your saved statements
Every statement you check is kept so it can be searched later (Money → *Search your saved statements*): type a name (small spelling slips are
fine: "rmesh kumr" finds "Ramesh Kumar", "meta verify" finds "Meta Verifie"), an amount (`1200`, `₹1,200.50`), a range (`500-2000`, `>5000`,
`<300`), part of a reference number (9 digits or more), or a name with an amount (`ramesh 350`). Filter by month, and delete a saved statement
when you do not want it kept.
- **What is kept:** the lines of the statement (date, text, amount, balance, reference), not the file. Each line's text, amount, balance and
  reference are **encrypted with your account's own key**, like Money entries; only the date and month stay readable.
- **How long:** until you delete the statement. There is no 4-month expiry on saved statements (the Money entries still follow the 4-month rule).
- **Sheet-only mode:** the lines are still kept (encrypted) in Stashr's database, because searching needs them there. Delete a saved statement to remove them.
- Uploading an overlapping statement again does not double the lines: shared lines move to the newest upload.

## Keeping 4 months
Each entry stays for 4 months (120 days after its date). In **Stashr storage** the database then deletes it (a message older than 4 months
read during the first sync is not kept; the statement check also looks only at the last 4 months). In **sheet only** mode older rows are
**moved, not deleted,** to the `Archive` tab once a day, and old messages from the first sync go straight there.

## Limits
- Only Federal Bank message formats are known (debit and credit via UPI, plus common IMPS/NEFT/ATM wording). A message the parser can't read
  is counted as "not understood" with its first words shown — send an example and the parser gets extended.
- The bank shortens names ("Meta Verifie"); person-to-person payments stay *Uncategorized* until you give them a category.
- SMS reading works only on Android, and only while you allow it. Nothing is read before the start date.
- In sheet-only mode reading the sheet takes a moment; the list is cached for under a minute.
- The app (2.5.0 and later) works with both modes unchanged: it only talks to the Stashr API, and an entry's `index` is just an opaque id.

## Months that "differ", and sorting by UPI name

- A statement is rarely your whole history, so Stashr never assumes a zero opening balance. It compares only the dates the statement covers.
- An entry that an earlier check verified but this newer statement does not have is **set aside** ("Not in statement", listed under Needs checking, not counted), never deleted. Entries you confirmed by hand stay counted. The statement's last day is not judged if it is still today. Each month shows how many entries were set aside and their amounts.
- Sorting: pick a category once and every payment to or from the same UPI id (or name, when there is no id) gets it, old ones included, and later ones follow the saved rule. "Sort quickly" lists the unsorted payments in groups for one-tap sorting; names like "No Remark" are sorted one by one.

## Check again with saved statements

Every statement you check is saved (encrypted, lines only). "Check again with my saved statements" (web and Android) runs the same matching on those saved lines: no file, no password. Choose a month first to check just that month. Use it after upgrades, or after the SMS side changed, to bring every month back in line with the statement. Lines of the same day are put back in the bank's order by following the running balance.

## Statements from Gmail

The bank (for example Federal Bank, `fedmail@federal.bank.in`) mails the statement as a password-protected PDF. In Money → **Statements from Gmail**:

1. **Connect Gmail (read-only)**: Google sign-in with the `gmail.readonly` scope. Stashr cannot send, delete or change mail. It only searches for mail from the saved sender with a PDF attached, and keeps nothing from the mail except its id (so it is not read twice).
2. **Save the PDF password** once. It is sealed with the account's data key (like the vault) together with the Google refresh token, is never sent back to the browser and never logged. "Forget password" and "Disconnect" delete them.
3. **Check the mail now**, or leave "Look by itself" on: about every 6 hours the home sweep looks for new statement mails. Each PDF is opened with the saved password and run through the same statement check as an upload, which settles the expenses (matches, corrects, adds what the SMS missed).

A mail whose PDF cannot be opened (no password saved, or a wrong one) is not marked as handled, so it is read after the password is fixed.

Server setup (not in the code, you do this once): the same Google OAuth client as the movie/Drive link (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, redirect `/photo-cloud/google/callback`), plus: enable the **Gmail API** in that Google Cloud project and add the `gmail.readonly` scope to the consent screen. Limits: `gmail.readonly` is a restricted scope. While the consent screen is in "Testing" status Google expires the refresh token after 7 days (Stashr then asks you to connect again); a personal app can avoid that by being set to "In production" for your own account, which shows an "unverified app" warning once. Scanned (picture) PDFs have no text and cannot be read.

Code: `server/router/expensesGmail.js`, `server/utils/gmailStatements.js`, `server/models/gmailLink.js`; tests `server/tests/gmailStatements.test.js`.

## Time, weekly pages, reversals and repeated messages

- **Time from the statement.** A statement line's time is read when the statement has it: a `Time` column, a time inside the date cell (`21/11/2026 20:04:11`), or `hh:mm:ss` in the narration. It is given to the matching stored payment that had no time, and to payments the statement adds. Many bank PDFs (including some Federal Bank layouts) have no time at all; then the SMS time stays and nothing is invented.
- **Debit and credit at the same minute.** A debit and a credit of the same amount at the same date and minute (a reversal, refund, or money moved and moved back) cancel each other: both are put in the category "Reversed" and are left out of the Payments list and the totals (the Payments card says how many pairs are hidden). Only entries with a time pair up, doubtful ("Flagged") ones never do, and the balance check still uses every entry.
- **Weekly pages.** Payments are sorted by date and time (newest first) and shown one week (Monday to Sunday) at a time, with Newer/Older week buttons and a week picker.
- **Two messages, one payment or two?** The same message arriving twice (or the inbox scanned again) is one entry. Two real payments of the same amount to the same place in the same minute stay two entries when their messages show different balances-after (or different references). If the messages have neither a reference nor a balance, Stashr cannot tell them apart and keeps one.

## Keep every entry for life

Stashr storage normally deletes an entry 120 days after its date. "Keep every entry for life" (Money -> Storage, or the checkbox on the statement card) sets every entry's expiry to the year 2200 and lets statements, SMS, manual entries and Gmail imports add entries of any age. Turning it off again puts each entry back on the 4-month rule by its own date, so older ones are then deleted by the database. Google Sheet mode already keeps everything (old rows move to the Archive tab).

## On the Android app

The Money screen now has the same four things as the website: payments paged one week at a time (Newer / Older), the "Statements from Gmail" card (connect opens Google in the browser; coming back to the app refreshes it), "WhatsApp group reminders" for bills, and the "Keep every entry for life" switch. The hidden same-minute debit/credit pairs note is shown too. The APK/OTA release workflow picks these up on the next release; nothing was run on a device.

## Check a statement on your own computer

`node server/scripts/statement-check.js "<statement file>"` reads a statement (PDF, Excel or CSV) locally and prints how many lines it read, whether every balance follows from the one above it (previous balance + credit - debit), each line that does not (with how far off it is) and the closing balance of every month, to compare with your bank. It asks for the PDF password without showing it (or reads `STATEMENT_PASSWORD`). It uses no database and no network, and `--json rows.json` saves the rows it read.

## Re-checking saved statements from your own computer

`server/scripts/money-recheck.js --api https://<your Stashr server> --email <you>` signs in as you (password typed hidden, sent only to your own server), turns on "keep every entry for life" if it is off, runs "Check again with my saved statements" for the whole statement and prints the progress and each month's result. `server/scripts/money-progress.js --email <you> --watch` is a read-only live count of the stored entries per month; it needs your database link in your own terminal (`export MONGODB_URI=...`), never in a file. It reads only month, date and status and decrypts nothing.

## Small mismatches and editing a manual entry

An entry you add by hand has an "Edit amount" button (website and Android; only entries added by hand, never messages or statement lines). When a statement is checked, an entry that has no exact line is also compared with the statement lines it is nearly equal to: the same type, a day either side, an amount within Rs 1 (or 0.5%), not hours apart when both have a time, and with a compatible name when both have a real one ("Unknown" says nothing). If exactly one entry fits exactly one line the statement corrects the amount and the entry's note says which line it was matched to ("matched to statement line <date> <reference>"). Two possible entries for one line, or one entry that fits two lines, are left alone.
