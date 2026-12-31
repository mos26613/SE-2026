# Privacy policy: Smart Student Task Hub

Last updated: 28 December 2026

Smart Student Task Hub is a student project at the Jerusalem College of Technology (JCT). It has a Chrome extension and a website, which show a student's Moodle assignments in one place. This page says what we collect, why, and who receives it. It is not an official service of JCT or of Moodle.

## What the extension collects

Nothing is read from Moodle or sent before you agree to the notice in the extension.

| Data | Why |
|---|---|
| **Your Moodle assignments** (moodle.jct.ac.il): name, course name and number, description, due date and link | To show them in your Task Hub dashboard. Read when you click Sync, and automatically when a Moodle page opens, at most once in 15 minutes |
| **Whether you are logged in to Moodle**: the extension checks Moodle's login cookie, and asks Moodle whether it still works | To tell you when syncing stopped because you were logged out. The cookie is never sent to us or saved by us |
| **Your Task Hub email and password**, when you sign in | To sign you in. The password is not saved in the extension. The login token it receives is saved encrypted on your computer |

The extension also notices when Microsoft's sign-in page opens, because JCT's Moodle sends you there to log in. It reads nothing on that page.

The extension does **not** collect your Moodle password, your grades, your messages, or your activity on other sites.

## What the website keeps

- Your email address, your assignments, and what you add yourself: notes (saved encrypted), reminders, semester dates and task status.
- The number of AI requests you made, for the daily limit. Not their text.
- If you connect Google Calendar: an encrypted token that lets us add the deadlines you choose. You can disconnect it at any time.
- Chat messages, appeal texts and uploaded exam pages are **not** saved on our server.

## Who receives the data

We do not sell your data, use it for advertising, or use it to decide on credit or loans. We share it only with the services that make Task Hub work:

| Service | What it receives |
|---|---|
| **Supabase** | Stores the accounts and the data above |
| **Microsoft Azure** | Runs our server |
| **Google Gemini** | The name, course, description and due date of assignments, to sort and summarize them, and what you write or upload to the AI assistant and the appeal assistant. Your email and name are not attached, and ID numbers we detect are hidden first. We use Gemini's free tier, where [Google may use the content to improve its products, and people may review it](https://ai.google.dev/gemini-api/terms) |
| **Google Calendar** | Only if you connect it: the deadlines you choose to add |

People on our team do not read your data, except when you ask us for help with it, or when security or the law requires it.

## Limited use

The use of information received by the extension complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements.

## Security

Data travels only over encrypted connections (HTTPS), and each student can reach only their own data.

## Your choices

- **Stop collecting:** sign out in the extension, or remove it from Chrome. Signing out also deletes the assignments and the login saved in the extension.
- **Delete your account and data:** write to us and we will delete them. We keep them until then.

## Contact

Write to the support email on the extension's Chrome Web Store page, or [open an issue on GitHub](https://github.com/mos26613/SE-2026/issues). Issues are public, so please don't write personal details there.

If we change what we collect, we will update this page and ask for your agreement again in the extension.
