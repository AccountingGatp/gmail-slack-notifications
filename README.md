# GATP Gmail → Slack notifications

A Vercel-ready integration for forwarding newly received messages from explicitly approved Gmail senders to one Slack channel. Pub/Sub push notifications trigger the backend; Gmail history identifies new messages, and a durable Redis checkpoint prevents most duplicate deliveries. No credentials belong in GitHub.

## Before deployment: costs and data

- Google Cloud Pub/Sub basic message delivery includes 10 GiB/month per billing account. A billing account is required; overages, storage and transfer can cost money. No paid resources are provisioned by this repository. [Pricing](https://cloud.google.com/pubsub/pricing).
- Vercel Hobby is personal/non-commercial only. For a business deployment use an existing appropriate Vercel plan, and check included quotas. [Vercel Hobby terms](https://vercel.com/docs/plans/hobby).
- Use a dedicated Upstash Redis **Free** database (not PAYG); its current free limits and upgrade conditions are at [Upstash pricing](https://upstash.com/pricing/redis). No automatic upgrade is required by this app. A persistent cursor is essential; do not use ephemeral serverless memory.
- Emails may contain client financial, payroll or health-related information. Use a restricted, authorized Slack channel and confirm organizational retention and privacy requirements before activation. Attachments are **not uploaded**. The database stores mailbox checkpoint, message IDs and timestamps, not the email body or credentials. Slack receives sender, subject, date and text body plus an original-message link and attachment names. Long messages are truncated with a notice. Gmail links work for people with access to the same mailbox, and may require switching accounts.

## 1. Google Cloud (existing project)

Enable Gmail API and Cloud Pub/Sub API in the same project as the OAuth client. Use the existing topic `gmail-notifications` and subscription `gmail-notifications-sub`. On the topic, grant `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub Publisher** role.

In Google Auth Platform > Clients, use a **Web application** OAuth client (or create one) with this additional Authorized redirect URI:

```
http://localhost:8765/oauth/callback
```

In Google Auth Platform > Data Access, add the Gmail read-only scope `https://www.googleapis.com/auth/gmail.readonly`. Configure the consent screen/audience and authorize your mailbox. For Google Workspace, an Internal app may be appropriate if your administrator permits it. An External app left in Testing may issue refresh tokens that expire after seven days. Production/verification and Workspace admin controls still apply. [Google OAuth documentation](https://developers.google.com/identity/protocols/oauth2/web-server).

## 2. Obtain the refresh token locally

Install Node.js 22 and Git. Clone the repo and run in its folder:

```sh
npm install
cp .env.example .env.local
```

On Windows PowerShell use `Copy-Item .env.example .env.local` instead of `cp` if needed. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GMAIL_EMAIL` to .env.local. This is the mailbox **receiving** email, not the approved sender.

```sh
npm run authorize
```

Open the printed Google authorization URL in your browser; sign in to the receiving mailbox. The callback writes the refresh token to the ignored local file `.gmail-token`. Copy it into the Vercel variable `GMAIL_REFRESH_TOKEN`, and delete the local token file when finished. If reauthorizing, remove the previous local token file first. Do not paste the token into chat, commit it, or upload it anywhere else.

## 3. Slack incoming webhook

Visit [Slack Apps](https://api.slack.com/apps), create an app from scratch, open **Incoming Webhooks**, enable them and add a webhook for the intended restricted channel. Copy the webhook URL into the private Vercel environment. Never send the webhook to GitHub. A webhook is associated with its configured channel.

## 4. Private state storage

Create a dedicated free Redis database at [Upstash](https://console.upstash.com/). Copy its REST URL and REST token (not the Redis TCP connection string) into Vercel. Do not use a paid plan unless explicitly approved.

## 5. Vercel

Import this repository as a new project, framework preset **Other**, Node.js 22, with default build/output settings. Add the following **Production** environment variables, then deploy/redeploy. Keep values private.

| Variable | Value |
|---|---|
| GOOGLE_CLIENT_ID | OAuth web client ID |
| GOOGLE_CLIENT_SECRET | OAuth client secret |
| GMAIL_REFRESH_TOKEN | Token obtained in step 2 |
| GMAIL_EMAIL | Receiving mailbox email |
| ALLOWED_SENDERS | Exact email address(es), comma separated |
| SLACK_WEBHOOK_URL | Slack Incoming Webhook URL |
| GMAIL_TOPIC | projects/YOUR_PROJECT_ID/topics/gmail-notifications |
| PUBSUB_SUBSCRIPTION | projects/YOUR_PROJECT_ID/subscriptions/gmail-notifications-sub |
| PUBSUB_SERVICE_ACCOUNT | Service account email used for authenticated push |
| PUBSUB_AUDIENCE | https://YOUR_DEPLOYMENT.vercel.app/api/gmail-push |
| UPSTASH_REDIS_REST_URL | Redis REST URL |
| UPSTASH_REDIS_REST_TOKEN | Redis REST token |
| ADMIN_SECRET | Random private string, at least 32 characters |
| CRON_SECRET | Different random private string, at least 32 characters |

Generate each secret separately with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Do not share them. Use the stable production domain and set PUBSUB_AUDIENCE exactly to the final URL, then redeploy if changed. Ensure production deployment protection permits requests to /api/gmail-push; this route verifies Google's signed ID token itself. The dashboard does not show email content or secrets and API access requires ADMIN_SECRET.

## 6. Complete Pub/Sub subscription

Open the existing subscription and edit it:

- Delivery type: **Push**
- Endpoint URL: your real production URL plus `/api/gmail-push`
- Enable authentication: **Yes**
- Service account: select a dedicated user-managed service account in the same project (or your existing authorized account). Set PUBSUB_SERVICE_ACCOUNT to the exact email.
- Audience: exactly the same URL entered for PUBSUB_AUDIENCE.
- Payload unwrapping: **Off**
- Do not retain acknowledged messages, enable exports or add transforms.

The Pub/Sub service agent may require the **Service Account Token Creator** permission on the selected service account; the administrator editing the subscription needs permission to act as that account. Follow [Google's authenticated push guide](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions). Do not create or upload service account keys: the backend validates signed JWTs without a private key.

Save. Confirm the endpoint is reachable. An unauthenticated request will return 401 (expected).

## 7. Activate and test

1. Open the deployed website. Enter ADMIN_SECRET and click Check connection.
2. Verify the receiving mailbox and sender allowlist, then click **Activate watch**. It establishes a checkpoint at the current mailbox state and does not send old mail.
3. Send a new test email from an allowed sender. Check the target Slack channel.
4. Send one from a different address; it should not be posted.
5. Click Sync now to ensure the same saved message is not reposted.

The daily Vercel job at 06:00 UTC renews the Gmail watch and synchronizes pending history. Gmail push can arrive more than once, or occasionally be delayed/dropped; the checkpoint plus daily fallback recovers ordinary missed notifications. The app skips SENT, DRAFT, SPAM and TRASH labels. Sender matching validates the parsed From address, not the display name; it does not authenticate the sender's real-world identity, so treat spoofing as possible.

## Operations and limitations

- Watch renewal is required at least once every seven days. Monitor Vercel cron logs and the dashboard expiration. If the history ID becomes invalid, manually review missed mail, then explicitly reset the checkpoint; reset intentionally skips old history.
- Delivery is at-least-once. A crash after Slack accepts a message but before its Redis acknowledgement may result in a duplicate. No silent advancement past a failed delivery. Deduplication markers expire after 30 days. A deleted message or spam/trash item may not be forwarded.
- Single mailbox, one channel; edit the allowlist via environment variables and redeploy. Keep the same Redis store across deployments. A new mailbox must be authorized and started separately.
- Large backlogs can require retries; processed history records are checkpointed incrementally. Slack rate limits and service outages trigger a retry rather than acknowledging the notification. No guaranteed real-time SLA. Pub/Sub may retry for the subscription retention period.
- To stop future forwarding, delete or disable push delivery and the Vercel cron; revoke the OAuth grant if you no longer need access. Do not delete an active subscription unless you intend to discard its undelivered notifications.
- Local unit tests: `npm test`. Live end-to-end testing requires the actual OAuth, Redis and Slack configuration.

## Files

- `index.html` — single-page administrator dashboard
- `api/gmail-push.js` — authenticated Pub/Sub push endpoint
- `api/admin.js` — token-protected start, sync, renew and explicit reset
- `api/renew.js` — scheduled daily renewal
- `lib/service.js` — Gmail API, sender checks, Slack delivery, durable checkpoint
- `scripts/authorize.mjs` — local OAuth authorization helper
- `.env.example` — private configuration template (placeholders only)
