# Founder bootstrap: instructions for the owner

**Status: not done.** No founder or staff account exists in any environment. The automated tests create throwaway staff in a test database; they are not evidence that the real accounts exist. Only the owner can complete this, with their own passwords.

## What it creates

One command creates the first staff accounts, once, on an empty staff table. It refuses to run if any staff account exists.

| Person | Role (architecture.md 3.13) |
|---|---|
| Aniket Raj (Founder) | `super_admin` (exactly one is required) |
| Lakshya Singh (Co-founder) | `admin` |
| Rishi Raj (Co-founder) | `admin` |

**All three founders hold every permission** (owner decision of 2026-12-22, OD-18): the bootstrap gives each person it creates all 20, including staff management, contact details, permanent deletion, safety settings, the emergency pause and the keyword list. Their departments only set a default dashboard focus and never limit access. The Super Admin account itself can not be disabled or edited through the console. See [permission-matrix.md](permission-matrix.md). Staff created later through the console start with a least-privilege default.

## Steps

1. Use the environment the accounts are for (local development first). The staff API listens on `127.0.0.1:3010` only and is never routed through EdgeFlow.
2. Make sure `ADMIN_SECRET_KEY` (at least 32 characters, from `ADMIN_SECRET_KEY_FILE` or the environment) is set and **kept**. It seals every authenticator secret; losing it means re-issuing every authenticator. Local development creates one with `npm run dev:secrets`. Do not reuse a development key in staging or production.
3. Write a file **outside the repository** (for example in your home folder), for instance `people.json`:

   ```json
   [
     { "login": "aniket.raj", "displayName": "Aniket Raj", "role": "super_admin", "password": "<your own passphrase>" },
     { "login": "lakshya.singh", "displayName": "Lakshya Singh", "role": "admin", "password": "<their own passphrase>",
       "departments": ["full-stack", "ai", "web-design"] },
     { "login": "rishi.raj", "displayName": "Rishi Raj", "role": "admin", "password": "<their own passphrase>",
       "departments": ["backend", "system-design"] }
   ]
   ```

   `departments` is optional and sets only each person's default dashboard focus (valid codes: `full-stack`, `ai`, `web-design`, `backend`, `system-design`, `support`, `business-development`, `hr`, `social-media`, `planning`); an unknown code stops the whole bootstrap with nothing created. Confirm the spelling of each display name (the owner's message writes "Lakshaya"). The logins above are suggestions: a login is 3 to 40 lowercase letters, digits, `.`, `_` or `-`, starting with a letter or digit. Each password is at least 12 characters and passes the password check. **Each person should choose and type their own passphrase; do not send passwords through chat or e-mail.** Passwords are never printed, logged or committed.
4. Run `npm run admin:bootstrap -- --file <path to people.json>`.
5. The command prints one authenticator link (`otpauth://...`) per person, **once**. Each person adds their own link to an authenticator app straight away. It is not stored in readable form and cannot be shown again.
6. Delete `people.json` (and clear the terminal history if the passphrases were typed into a shell). Never commit it; `.gitignore` does not protect a file you place inside the repository.
7. Start the API and the console (`npm run dev --workspace @jingle/admin`, then `http://127.0.0.1:5174`) and have each person sign in with login, password and the six-digit code. The first sign-in of each account confirms it works.

## Afterwards

- Record in `summary.md` and `memory.md` that the accounts were created, by whom and when (no passwords, no links).
- Account recovery: a Super Admin can set a new password for a staff account in the console (with a password confirmation), which also issues a new authenticator link, shown once. Any founder Admin can reset the other Admin's credentials, but **nobody can reset the Super Admin's** (there is only one, and the console refuses it), so if that person loses both the password and the authenticator there is no tested route back in this build. Keep the authenticator backed up (OD-18 is still open).
- Staging and production need a separate bootstrap on that database, a separate `ADMIN_SECRET_KEY`, and an access mechanism for the admin host (OD-31), none of which exist yet.
