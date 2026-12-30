# GATP Gmail → Slack notifications

A Vercel-ready integration to forward newly received email from approved sender addresses to one Slack channel. Gmail Pub/Sub notifications trigger the backend; Gmail's `SLACK_FORWARDED` label tracks successful delivery. **No Redis or external database required.**

## Costs and privacy

- Pub/Sub basic message delivery includes 10 GiB/month per billing account. Billing is required; excess usage, storage and transfer may incur charges. [Google pricing](https://cloud.google.com/pubsub/pricing).
- Vercel Hobby is for personal/non-commercial use; for business, use your existing appropriate Vercel plan and check quotas. [Vercel plans](https://vercel.com/docs/plans/hobby).
- Slack receives sender, subject, date, text body, attachment names (not files) and a link to Gmail. Long messages are truncated with a notice. Use an authorized restricted Slack channel for client information. The original message remains in Gmail.

## 1. Google Cloud

Enable Gmail API and Cloud Pub/Sub API in the same project as the OAuth client. Use existing topic `gmail-notifications` and subscription `gmail-notifications-sub`. On the topic grant `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub Publisher** role.

In Google Auth Platform > Clients, use a **Web application** OAuth client with this additional authorized redirect URI:

```
http://localhost:8765/oauth/callback
```

In Google Auth Platform > Data Access, add `https://www.googleapis.com/auth/gmail.modify`. Modify scope is needed to add the tracking label; the app does not delete messages or mark them read. Reauthorize if previously granted only read-only scope. For Google Workspace an Internal app may be appropriate if permitted by your administrator. External apps in Testing may issue refresh tokens that expire after seven days. Production/verification and Workspace admin controls still apply. [Google OAuth documentation](https://developers.google.com/identity/protocols/oauth2/web-server).

## 2. Get the Gmail refresh token locally

Install Node.js 22 and Git. Clone the repository and run:

```sh
npm install
cp .env.example .env.local
```

On Windows PowerShell use `Copy-Item .env.example .env.local`. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GMAIL_EMAIL` to .env.local. This is the **receiving mailbox**, not the approved sender.

```sh
npm run authorize
```

Open the displayed authorization URL, sign in to the intended Gmail account and authorize. The local callback saves the refresh token in ignored file `.gmail-token`. Copy it only to Vercel's `GMAIL_REFRESH_TOKEN`, then delete that local token file. Delete any previous local token file before reauthorizing. Do not commit secrets or paste them into chat.

## 3. Slack

Open [Slack Apps](https://api.slack.com/apps), create an app from scratch, enable Incoming Webhooks, and create a webhook for the intended restricted channel. Copy the private webhook URL into Vercel.

## 4. Vercel

Import the repository, framework preset **Other**, Node.js 22, with default build/output settings. Configure the following Production environment variables and redeploy. Remove prior UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN variables if present.

| Variable | Value |
|---|---|
| GOOGLE_CLIENT_ID | OAuth web client ID |
| GOOGLE_CLIENT_SECRET | OAuth client secret |
| GMAIL_REFRESH_TOKEN | Token obtained in step 2 with gmail.modify |
| GMAIL_EMAIL | Receiving mailbox email |
| ALLOWED_SENDERS | Exact email address(es), comma-separated |
| SLACK_WEBHOOK_URL | Slack Incoming Webhook URL |
| GMAIL_TOPIC | projects/YOUR_PROJECT_ID/topics/gmail-notifications |
| PUBSUB_SUBSCRIPTION | projects/YOUR_PROJECT_ID/subscriptions/gmail-notifications-sub |
| PUBSUB_SERVICE_ACCOUNT | Service account email used for authenticated push |
| PUBSUB_AUDIENCE | https://YOUR_DEPLOYMENT.vercel.app/api/gmail-push |
| FORWARD_FROM | Fixed start date/time with timezone, e.g. 2026-12-30T18:00:00+05:30 (choose your actual start time) |
| ADMIN_SECRET | Random private string at least 32 characters |
| CRON_SECRET | Different random private string at least 32 characters |

Generate each secret separately with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep them private. **FORWARD_FROM prevents sending old emails.** Set it to the actual time forwarding should begin; do not move it forward on each deployment or you may skip messages. An earlier date can forward historical emails. Choose the cutoff carefully before activation.

Use the stable production domain and set PUBSUB_AUDIENCE to the exact final push URL. Ensure deployment protection permits /api/gmail-push; the route verifies the signed Google ID token itself.

## 5. Pub/Sub subscription

Edit the existing subscription:

- Delivery type: Push
- Endpoint: the production URL plus `/api/gmail-push`
- Enable authentication: Yes
- Service account: your designated service account from this project; its exact email goes into PUBSUB_SERVICE_ACCOUNT
- Audience: the exact same endpoint URL
- Enable payload unwrapping: Off
- No exports, transforms or acknowledged-message retention

The Pub/Sub service agent may require Service Account Token Creator permission on the selected service account. See [Google authenticated push guide](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions). No service account key is needed.

## 6. Activate and test

1. Open the deployed application, enter ADMIN_SECRET and select Check connection.
2. Confirm the receiving mailbox, exact sender allowlist and forwarding start date.
3. Click Activate watch. This creates `SLACK_FORWARDED` in Gmail, registers Gmail's watch, then checks for eligible email received since FORWARD_FROM.
4. Send a test email from an allowed address. Check the Slack channel and the label on the original Gmail message.
5. Send one from another address (should not post). Click Sync now (already labeled email should not repost).

Gmail push notifies the backend of mailbox changes, rather than delivering actual email content. The backend searches for matching, unlabeled email at or after FORWARD_FROM, confirms the actual parsed From address and receipt date, sends the message, and adds the label **only after Slack accepts it**. Inbox or archived incoming messages are eligible; SENT, DRAFT, SPAM and TRASH are excluded. Do not manually remove SLACK_FORWARDED from sent messages.

Daily Vercel cron at 06:00 UTC renews the Gmail watch and checks for missed email. Watch must be renewed at least every seven days. Monitor Vercel cron logs; use Renew watch if needed. The dashboard checks Gmail access and tracking label existence; persistent watch expiration or last-run metrics are not available without separate storage. Manual actions display the most recent result for the current page session.

## Reliability and limitations

- There is no database, durable lock, or history cursor. Gmail labels provide best-effort deduplication. Simultaneous pushes can both see an unlabeled message, and a failure after Slack accepts it but before Gmail labels it can cause a duplicate.
- A failed Slack post leaves the message unlabeled; retries and daily synchronization will check for it again. Gmail indexing may be delayed. Very large backlogs may require multiple retries. No guaranteed instant delivery SLA.
- The exact parsed From address is compared, not its display name; this does not authenticate the sender's real-world identity. Treat spoofing as possible.
- Single receiving mailbox and Slack channel; change ALLOWED_SENDERS or webhook via Vercel variables and redeploy. Keep FORWARD_FROM unchanged unless intentionally changing the eligible date range. Do not delete the tracking label.
- To stop forwarding, disable push and cron and revoke the Gmail OAuth grant if no longer required.
- `npm test` runs the local unit tests. A live end-to-end test requires the actual private credentials and Slack webhook.

## Files

- `index.html` — administrator dashboard
- `api/gmail-push.js` — authenticated push endpoint
- `api/admin.js` — authenticated administrator actions
- `api/renew.js` — scheduled watch renewal
- `lib/service.js` — Gmail label, search, sender checks and Slack forwarding
- `scripts/authorize.mjs` — local OAuth authorization helper
- `.env.example` — environment variable template (no secrets)
