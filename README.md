# Relay

An employee helpdesk for [Harborview College](CLIENT-BRIEF.md), a fictional campus with IT and Facilities teams.

A small, single-server helpdesk with a Node.js API and SQLite storage. The web app and API share one origin. No external runtime packages are required.

## Run locally

Use Node.js 24.12 or newer. Run `npm start` from the repository and open [Relay](http://127.0.0.1:3210). The first person on this computer to finish setup creates the admin account. Complete setup before sharing access. Local mode binds only to loopback. Keep port 3210 private and do not proxy local mode.

Run `npm test` for an isolated API and persistence test. The Node 24 SQLite experimental warning is expected.

For the optional browser workflow test, install Chrome and run `npm install --no-save --package-lock=false playwright-core`, then `node campus-check.mjs`. It creates a temporary SQLite database and prints the screenshot directory.

## Accounts and tickets

- Admins use the avatar menu → People to create accounts, change roles, or disable access. Have each person change their initial password under Account. There is no email delivery or automated password recovery.
- Employees request access from the sign-in page. An admin must verify identity manually and approve or decline the request under People. Relay does not verify email ownership.
- Admins manage departments, categories and agent access. Agents work their assigned department or all departments if granted that scope. Support teams can claim, transfer, assign, prioritize, reply and resolve. Admins can review response and resolution metrics and export reports as CSV.
- New tickets and replies accept up to three PNG, JPEG, PDF or plain text files totaling 5 MB per message. SQLite holds the attachments. Downloads require access to the ticket. Treat uploads as untrusted, as no malware scanner is included.
- Notifications appear in Relay. Queue counts include open, unassigned tickets in the same department, ordered by priority then creation order.
- Users see their own active and resolved tickets. Replying to a waiting or resolved ticket reopens it.
- Initial deadlines are 1, 4, 8 or 24 hours for urgent, high, normal or low priority. Changes to priority leave the initial deadline intact.
- Sessions expire after 12 hours. Changing a password revokes other sessions. Disabling access or changing a role invalidates all sessions for that account.
- Browser-only demo records are separate from the database. Data lives in `data/relay.sqlite` by default. Keep the database and its WAL files together. Stop the server before copying the directory for a backup.

## Deploy with HTTPS

Build the included Dockerfile. Use one instance with a persistent volume mounted at `/data` writable by the node user (UID 1000). Forward HTTPS traffic to PORT (default 3210). Set PUBLIC_ORIGIN to the exact public HTTPS origin without a trailing slash. Set SETUP_TOKEN to a private random value of at least 32 characters using your host's secret manager. Open the site, enter this key at first setup, and remove the environment secret once your admin exists. Never put secrets in Git. Health check path is `/health`.

For a non-container deployment also set NODE_ENV=production and DATA_DIR to a persistent writable directory. Use a private upstream behind the HTTPS endpoint. Configure backups and request limits on the host. The app reads the visible queue with its conversations into memory and is intended for small teams. It does not support multiple server replicas.

## Personal hosting on alwaysdata

For a personal project, use a single Node.js site with Node 24 and a persistent directory outside the site's public files. Clone the GitHub repository to ~/relay and run node /home/ACCOUNT/relay/server.js with ACCOUNT replaced by your hosting account name. Set NODE_ENV=production, NODEJS_VERSION=24, PUBLIC_ORIGIN=https://ACCOUNT.alwaysdata.net, DATA_DIR=/home/ACCOUNT/relay-data and SQLITE_JOURNAL=DELETE. Use the exact HTTPS address assigned to the site and enable HTTPS redirection. Keep the provider's IP and PORT values. Use a private SETUP_TOKEN as described above. Verify file locking on the selected storage and keep a backup before storing real tickets.
