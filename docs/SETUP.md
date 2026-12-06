# One-time setup (for Andrew)

About 20 minutes. **Use a computer** for parts 1–2 and 4: the Apps Script editor and Gmail filters don't work in the phone apps. Part 3 works on a phone.

Sign in to Google as **akresses99@gmail.com** before you start.

## 1. Install the script (10 min)

1. Open the sheet: <https://docs.google.com/spreadsheets/d/1yTb8aKt1nzIf7hcC2z53Jz31LVTUmDX6Ahppy_wJtlw/edit>
2. Menu **Extensions → Apps Script**. A new tab opens.
3. Click the project name ("Untitled project") at the top left and rename it **Contact page backend**.
4. In the file **Code.gs**, select all the existing code and delete it.
5. Paste the whole of `apps-script/Code.gs` (from the repository; the Orchestrator will send it). Click the **Save** icon (or Ctrl/Cmd+S).
6. In the toolbar's function menu (next to **Debug**), choose **setup**, then click **Run**.
7. Google asks for permission:
   - **Review permissions** → choose **akresses99@gmail.com**.
   - "Google hasn't verified this app": click **Advanced** → **Go to Contact page backend (unsafe)**. This warning is normal for your own scripts.
   - Click **Allow**. The script asks to see and edit your spreadsheets, send email as you, and run on a schedule.
8. The log at the bottom should say **"Setup complete…"**. The sheet now has two new tabs, **Contacts** and **Visits**. Your original tab is not touched.
9. *(Optional)* Choose **sendTestEmailToMe** → **Run**. Check that the sample email looks right on your phone.

## 2. Publish it as a web app (3 min)

1. Top right: **Deploy → New deployment**.
2. Click the gear next to "Select type" → **Web app**.
3. Description: `v1`. **Execute as: Me**. **Who has access: Anyone**. Choose exactly these settings; with other settings, visitors would be asked to sign in.
4. Click **Deploy** (approve again if asked).
5. Copy the **Web app URL**. It ends in `/exec`. **Send this URL to the Orchestrator.** It isn't a secret, but it's what connects the page to your sheet.

> **If you change the script later:** use **Deploy → Manage deployments** → pencil icon → **Version: New version** → **Deploy**. This keeps the same URL. Choosing "New deployment" again would create a *different* URL.

## 3. Turn on Sheets notifications (2 min; works on a phone browser)

1. In the sheet: **Tools → Notification settings → Edit notifications**.
2. Choose **Any changes are made** and **Email – right away**. Click **Save**.

Then ask the Orchestrator to run a test submission. **If no "…was edited" email arrives within about 5 minutes,** Google is treating the script's edits as your own and won't notify you. In that case, tell the Orchestrator. The fix is one line in the script (`OWNER_ALERT_TO`), and you'd skip part 4.

## 4. Forward the notifications to your work inbox (5 min)

**a. Add the forwarding address (one time)**

1. Gmail on the web → gear icon → **See all settings** → **Forwarding and POP/IMAP**.
2. **Add a forwarding address** → `akresses@nexightgroup.com` → **Next** → **Proceed** → **OK**.
3. Google sends a confirmation email to akresses@nexightgroup.com. Open it there and click the link (or type the code it contains in the Gmail settings page). Check your work spam/quarantine if it doesn't arrive.
4. Back in **Forwarding and POP/IMAP**, leave **Disable forwarding** selected. You only want the filter below to forward, not all your mail. Click **Save Changes**.

**b. Create the filter**

1. Wait for the first Sheets notification email (from part 3's test) and open it.
2. Click **⋮** (More) → **Filter messages like this**. Gmail fills in the sender.
3. In **Subject**, add `New Contacts`. Click **Create filter**.
4. Tick **Forward it to** → choose `akresses@nexightgroup.com`. Tick **Also apply filter to matching conversations** if you like. Click **Create filter**.

## Done. Day-of checklist

- New contacts appear in the **Contacts** tab. **Email status** shows *Sent*, or *Queued* when Gmail's daily limit (about 100) is used up. Queued emails go out automatically within the hour after the limit resets.
- Page visits appear in the **Visits** tab, one row per visit (source `qr` = scanned card).
- Don't rename the **Contacts** or **Visits** tabs, and don't reorder their columns.
