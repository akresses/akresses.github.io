# One-time setup (for Andrew)

About 15 minutes on a **computer**: the Apps Script editor doesn't work in the phone apps. Sign in to Google with the account that owns the **New Contacts** sheet.

## 1. Install the script

1. Open the **New Contacts** sheet in Google Sheets.
2. Menu **Extensions → Apps Script**. A new tab opens.
3. Click "Untitled project" at the top left and rename it **Contact page backend**.
4. In **Code.gs**, select all the existing code and delete it. Paste the whole of `apps-script/Code.gs` (the Orchestrator sends it). Click **Save** (or Ctrl/Cmd+S).
5. In the function menu next to **Debug**, choose **setup**, then click **Run**.
6. Google asks for permission:
   - **Review permissions** → choose your account.
   - "Google hasn't verified this app" → **Advanced** → **Go to Contact page backend (unsafe)**. This is normal for your own script.
   - On the access screen, tick **Select all** so every permission is ticked: spreadsheets, send email, run when you're not there. Then click **Continue**. *If any box is left unticked, emails or the hourly queue will fail later.*
7. The log at the bottom should say **"Setup complete…"**. The sheet now has **Contacts** and **Visits** tabs; your original tab isn't touched.
8. **Check both schedules exist:** click the clock icon (**Triggers**) in the left bar. You should see **processQueue** (every hour) and **sendDigest** (daily, 9–10 pm).
9. **Send yourself a test** (required): choose **sendTestEmailToMe** → **Run**. Open the email on your phone and check that it looks right.

## 2. Publish it as a web app

1. **Deploy → New deployment** → gear next to "Select type" → **Web app**.
2. Description `v1`. **Execute as: Me**. **Who has access: Anyone**. Choose exactly these; with anything else, visitors would be asked to sign in.
3. **Deploy**, then copy the **Web app URL** (it ends in `/exec`) and **send it to the Orchestrator**.

> **Changing the script later:** **Deploy → Manage deployments** → pencil → **Version: New version** → **Deploy**. This keeps the same URL. A *New deployment* would create a different URL.

## How you'll hear about new contacts

You get a short email at akresses@nexightgroup.com for each new contact, from "Contact page". On a busy day, once spare sending capacity runs low, the rest arrive in **one summary email around 9 pm Eastern** instead. Nothing else to set up: no Sheets notifications or Gmail filters are needed.

## If you get spammed: pause the form

This works from a phone browser (in Chrome or Safari, use **Request desktop site**), though it's easier on a computer.

1. Go to **script.google.com** → **Contact page backend** → **Project Settings** (gear icon).
2. Under **Script properties**, click **Edit script properties**, change **ACCEPTING** from `true` to `false`, then **Save**.

The page keeps working and submissions are still saved to the sheet, but **no emails go out** (status "Held"). Set it back to `true` to resume. To send an email to one held contact later, change that row's **Email status** to `Queued`; it goes out within the hour.

Emails stop automatically after **31 Jan 2027**; rows are still logged after that. Ask the Orchestrator to change the date.

## Day-of tips

- **Email status:** *Sent*; *Queued* (the day's sending limit was reached, it goes out automatically next day); *Held* (not sent: paused, past the end date, or a no-JavaScript post over its daily limit); *Check: send not confirmed* (rare: look at your Sent folder).
- **Don't sort, delete or insert rows in Contacts while the page is live.** Use **Data → Create a filter view** to sort or filter, which doesn't move rows.
- Don't rename the tabs or reorder their columns. The **Rejected** tab holds submissions blocked as bots, in case a real person was caught.
