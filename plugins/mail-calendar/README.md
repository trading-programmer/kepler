# Mail & Calendar

Your calendar and mail in Kepler, from Google or from Microsoft.

## What it does

- Your meetings on the orbit's horizon.
- Mail sorted into what needs you, what is information and what is noise, by your own words on what matters.
- Reminders of your events.
- The Mail station: your mail to read, and a Claude session from any mail: you drive it (**Session**) or Kepler does and reports back (**Take care of it**). **Reply**: a draft in your voice, then Outlook's compose window with it — you send it there, from either mailbox.

## Two ways in

- **Google:** Gmail and Google Calendar through an OAuth client of your own (a free Google Cloud project). Read, and written only on your confirmed word.
- **Microsoft:** Outlook's calendar through its published ICS link, and mail through a Power Automate flow that saves it into a OneDrive folder. Read only; no Microsoft Graph permission needed.
- **A mail as a file**, whatever the provider: in Outlook, open the mail and **… → Save as**. The .eml lands in Downloads; Kepler takes it within seconds, with its attachments, and opens the Mail station on it. For a tenant that lets nothing read your mailbox.

## Cost

Free. Sorting mail makes a short model call per new mail.
