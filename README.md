# Balaji Group Contractor Rewards Program

Balaji Group's branch-based contractor rewards app tracks members, purchase bills, sales rankings, and trip eligibility. The frontend is in [`BT Tiles/`](./BT%20Tiles/) and the Node.js API is in [`backend/`](./backend/).

## Run locally

Install **Node.js 24 or later**. No dependencies need to be installed. From the repository root, create a local configuration file if you don't already have one:

```powershell
cd backend
if (-not (Test-Path -LiteralPath .\.env)) {
    Copy-Item -LiteralPath .\.env.example -Destination .\.env
}
```

Before first startup, fill any blank password settings in `backend\.env` with a different strong password for the admin and each branch (12–100 characters). There are no built-in passwords. If your local configuration is already filled in, keep it; do not overwrite it with the blank template.

From `backend`, start the app:

```powershell
node --env-file=.env server.js
```

Open [http://localhost:8000](http://localhost:8000). If port 8000 is in use, set `PORT=8001` in `.env` and open [http://localhost:8001](http://localhost:8001). Run `npm test` from `backend` for the SQLite and HTTP integration tests.

On subsequent starts, the same command loads your local settings, including `PORT`. `npm start` does not load `.env`; it can still use the existing SQLite credentials. Password settings are only used during first initialization and do not overwrite changes made in the admin panel.

## View and edit bills

- In **View Member**, click a member's name to open their **Bill History**. It lists every bill for that member, with its date, site, and amount.
- To change a bill, click **Edit Bill** beside **Remove**, select the existing bill, and click **Save Changes** after editing its date, site, or amount.

## Local data and backups

The server creates `backend/data/balaji.sqlite`. If `backend/data/db.json` exists, the first launch imports its members, bills, and password hashes without modifying the original. Members and bills are stored per branch. Stop an older instance before the first SQLite startup; users with old login cookies must sign in again.

The runtime data directory and `backend\.env` are ignored by Git. Only the blank `backend\.env.example` template belongs in version control. Keep databases, backups, login logs, and secrets out of Git, including when using a custom `DATA_DIR`.

## Sign in

- **Admin Login:** Enter your name and the shared admin password.
- **User Login:** Enter your name, select your branch, and use that branch's shared password.

To change the shared admin password, sign in and open **Admin Panel → Change Admin Password**. Enter the current password and confirm a new one (12–100 characters). All admin sessions are signed out; admins must use the new password to sign back in. Branch passwords and branch sessions are unchanged. Changing `ADMIN_PASSWORD` in `.env` does not reset an existing database's password.

Admins can also change branch passwords (requires the branch's current password).

## Concurrent sign-ins

- Up to **five active admin sessions total**, regardless of the name entered.
- Up to **four active branch sessions per branch and manager name**. Letter case and extra spaces do not create a new manager name for the limit.
- Different browser profiles or devices get separate sessions. Signing in again in the same browser replaces its current session. Logging out frees that slot; otherwise a session expires eight hours after sign-in. Closing a browser tab does not free a slot.
- These are shared-password logins. Names are self-reported and do not prove who signed in.

## Branch manager login history

Open **Admin Panel → Branch Manager Login History** to see the latest 100 successful branch sign-ins. **Download full log** exports all recorded entries. The server also writes `backend/data/branch-logins.jsonl`, with a UTC timestamp, branch, and entered name per line. No passwords or session tokens are recorded. Failed attempts and sign-ins before this feature are not listed.

## Reset records at year-end

Back up the database first. In **Admin Panel → Reset Database Records**, open the reset page and accept both confirmation prompts. Cancel either prompt to leave the data unchanged. The reset permanently clears members and bills across all branches while preserving passwords, active sessions, settings, and login history. It runs only when an admin requests it; there is no automatic schedule or yearly limit.

## Access from other devices

### Deploy on Railway

Use the [root Dockerfile](./Dockerfile) with one Railway service and leave the service's Root Directory unset. The image includes the frontend and backend, but the [Docker build allowlist](./.dockerignore) excludes local configuration, the database, logs, and keys.

Attach a persistent volume at `/data` before the first deployment. The container defaults to `DATA_DIR=/data` and `HOST=0.0.0.0`. In Railway's service variables, set `SECURE_COOKIES=1` and provide fresh passwords for the admin and all seven branches using the names in [the environment template](./backend/.env.example). Leave `PORT` unset so Railway supplies it. Generate an HTTPS domain under **Settings → Networking → Public Networking**.

### Other hosting

The default listener is local only (`127.0.0.1:8000`). For real use, run one application process behind an HTTPS reverse proxy that preserves the public `Host` header, set `SECURE_COOKIES=1` before starting the app, and have all devices use the same HTTPS URL. If you imported an older database, replace any legacy demo passwords before enabling remote access. `HOST` and `PORT` override the bind address and port when needed. `DATA_DIR` overrides the storage location and must stay outside the public frontend directory.
