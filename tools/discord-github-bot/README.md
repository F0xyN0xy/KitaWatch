# KitaWatch Discord ↔ GitHub feedback bot

Standalone Node.js service. It is intentionally separate from the Tauri desktop app and its release workflow.

## Current scope

- Watches one configured Discord forum channel.
- New forum posts receive moderator-only Approve / Reject buttons.
- Approval creates one GitHub issue and stores the Discord thread ↔ issue mapping in SQLite.
- Discord forum tags named `Bug`, `Enhancement` (or `Feature Request`), and `Question` map to GitHub labels `bug`, `enhancement`, and `question` when creating an issue.
- Newly created issues receive the `status: triage` label. Closing an issue replaces workflow-status labels with `status: resolved`; reopening replaces them with `status: triage`. Other labels, including type labels, are preserved.
- Discord comments on approved threads are mirrored to GitHub; GitHub issue comments are mirrored to Discord.
- GitHub issue close/reopen webhooks update the Discord thread status where configured.
- Webhook signatures are verified and event delivery IDs are deduplicated.

Create these GitHub labels in the repository before approving submissions: `bug`, `enhancement`, `question`, `status: triage`, `status: in-progress`, and `status: resolved`. The bot applies the type labels only when the matching Discord forum tag is applied to the post. The `status: in-progress` label is available for manual workflow tracking; the bot removes it when the issue is closed or reopened.

## Requirements

- Node.js 20+
- A Discord bot installed with the `bot` and `applications.commands` OAuth2 scopes, plus View Channels, Send Messages, Read Message History, and Manage Threads (for status/archive actions) permissions.
- Enable the **Message Content Intent** in the Discord Developer Portal.
- Create a **Forum Channel** in a Community-enabled Discord server (not a regular text channel). Create optional forum tags such as `Pending`, `Approved`, `Rejected`, and `Resolved`, then copy their IDs into the matching environment variables.
- Give the bot role these channel permissions on that forum and its threads: **View Channel**, **Send Messages in Threads**, **Read Message History**, and **Manage Threads**. Manage Threads is needed to change tags and archive/unarchive posts. Avoid granting Administrator.
- Create a dedicated moderator role and put its role ID in `DISCORD_MODERATOR_ROLE_IDS` (comma-separated for multiple roles). Members with this role can approve/reject; ordinary members cannot.
- A GitHub fine-grained personal access token restricted to `F0xyN0xy/KitaWatch`, with Issues read/write.
- A publicly reachable HTTPS endpoint for GitHub webhooks.
- Persistent storage for the SQLite database. Do not use an ephemeral directory: losing the database loses the mapping and deduplication state.

## Configure

1. Copy `.env.example` to `.env` and fill in the values. Never commit `.env`.
2. In Discord Developer Mode, copy the server, forum channel, and moderator role IDs.
3. Create a GitHub webhook for `issues` and `issue_comment` events, pointing to `https://YOUR-DOMAIN/webhooks/github`. Choose **application/json** and use the same random secret as `GITHUB_WEBHOOK_SECRET`.
4. In WispByte, select Node.js, set the service's startup command to `npm start` after building, and set environment variables in the host's secret/config panel. Build with `npm install && npm run build`.
5. Set `DATABASE_PATH` to a path on persistent storage and confirm WispByte forwards its public HTTPS domain to the process port.

For local development:

```sh
npm install
cp .env.example .env
npm run dev
```

## Diagnostics

The service logs structured JSON lines to stdout/stderr, including startup checks, Discord gateway connection, permission checks, webhook receipt/signature failures, comment sync failures, and GitHub API errors. Never include bot tokens or webhook secrets in logs.

- `GET /health` returns HTTP 200 only while the Discord Gateway is connected (otherwise 503). Its JSON includes process uptime, gateway latency, and connected guild count; it is suitable for external HTTP monitoring.
- `GET /diagnostics` is disabled (404) unless `DIAGNOSTICS_TOKEN` is set. When enabled, call it with `Authorization: Bearer YOUR_DIAGNOSTICS_TOKEN`. It checks SQLite writes, Discord connection/forum permissions, and GitHub repository access. The endpoint does not return credentials; keep the diagnostics token private.
- In WispByte, inspect the service console/logs first. If startup fails, check missing environment variables, Node.js version, native dependency installation for `better-sqlite3`, and the configured persistent database path.

## Important hosting checks

Before enabling the GitHub webhook, confirm WispByte provides both (a) a persistent writable path for SQLite and (b) inbound HTTPS routing to the process's `PORT`. A domain alone does not guarantee inbound webhooks work. If either is unavailable, use a managed PostgreSQL database or a host with persistent storage and public HTTP ingress.

## Security and behavior

- Only the configured forum is processed.
- Only members with one of the configured moderator roles can approve/reject.
- The original Discord post becomes the GitHub issue body and includes a link back to the forum thread.
- Comments are mirrored only after approval. Bot-generated mirror messages are marked and ignored on the return path to avoid loops.
- The service does not edit GitHub issue descriptions when the Discord starter post is edited.
- Keep the GitHub token and webhook secret private. Use the narrowest token permissions possible.

## Community statistics and bot presence

The bot can publish a rotating Discord activity and a `/stats` slash command using real KitaWatch statistics:

- **Registered accounts** are counted from Supabase Auth, including anonymous accounts.
- **Discord-linked accounts** are counted separately from the providers linked to each Auth user.
- **GitHub release downloads** are the sum of download counts for assets attached to published releases. This is not a count of unique people or installations.

Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the hosting provider's private environment-variable panel to enable account counts. The service-role key is highly privileged: keep it only on the bot server, never put it in the desktop app, website, source control, or Discord. The bot uses the Supabase Auth Admin list-users endpoint server-side and paginates through users so anonymous accounts are included.

The existing `GITHUB_TOKEN` is also used to read release assets. For a fine-grained token, grant **Contents: read** in addition to the Issues permissions needed by the feedback bridge.

The bot registers `/stats` as a guild command when it connects. Its activity rotates between registered-account and GitHub-download totals when those values are available. `COMMUNITY_STATS_REFRESH_MS` controls the refresh/rotation interval; values are clamped to at least one minute. The default is 15 minutes.

No individual user data is exposed by `/stats`; it returns aggregate counts only. The bot does not label registered accounts as active users because the app does not currently have a reliable active-user measurement.
