# tiger2AF

[简体中文](README.md)

A self-hosted two-factor authenticator with Google sign-in, end-to-end encrypted sync, offline codes, QR import, and JSON backups.

## Google OAuth setup

1. Configure the app branding and audience in Google Auth Platform. Add the accounts that will sign in as test users if the app is in testing mode.
2. Create a **Web application** OAuth client and register the exact callback URL, such as `https://2fa.example.com/api/auth/google/callback`. Local development can use `http://localhost:3000/api/auth/google/callback`.
3. Set these values in your deployment environment.

| Variable | Value |
| --- | --- |
| `APP_ORIGIN` | The public site origin, such as `https://2fa.example.com` |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `SESSION_SECRET` | A 64-character hex secret. Rotating it invalidates existing sessions |
| `GOOGLE_ALLOWED_EMAIL` | Optional. Limit sign-in and vault access to one verified Google account email address |

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

[Google OpenID Connect setup](https://developers.google.com/identity/openid-connect/openid-connect)

## Docker or Node.js

Copy [`.env.example`](.env.example) to `.env` and fill in the required variables. Set `GOOGLE_ALLOWED_EMAIL` for a single-account installation.

```sh
docker compose up -d --build
```

The default port is 3000 and SQLite data is stored in `./data/2fa.db`. The container runs as UID 1001, which needs write access to `./data`. Back up that directory before upgrades. Use a TLS reverse proxy for a public deployment.

To run locally on Node.js 22.9 or later, run `npm ci` and `npm start`. You can set `PORT` and `DB_PATH` to change the defaults.

## Cloudflare Workers

Use `.dev.vars` for local development and Worker secrets for production. Wrangler provisions the SQLite-backed Durable Object binding used to store the encrypted vault for each Google account.

```sh
npm ci --ignore-scripts
npx wrangler@4.59.1 dev
npx wrangler@4.59.1 deploy
```

The manual Worker workflow uses `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets. The tagged or manually triggered Docker workflow uses `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`.

## Vault and migration

After signing in with Google, open the temporary code generator from the header. Enter one Base32 secret per line, optionally prefixed with a label and a vertical bar. Codes are generated in the browser, and the copy buttons copy only the six-digit codes. Closing the dialog clears its inputs and results.

Google signs you in, then your vault passphrase encrypts and decrypts the keys on your device. To use another device, sign in with the same Google account and enter the same vault passphrase. An unlocked tab can generate codes offline while its session is valid.

Filter keys by the built-in Google, AWS, GitHub, Microsoft, and Other groups. Choose a group when adding or editing a key. JSON backups preserve group assignments.

To add one key manually, enter an email address, username, or label and paste the Base32 secret. Spaces and letter case are accepted as pasted.

To replace a secret, edit its existing entry and enter the new Base32 value. To copy an existing Google Authenticator entry, export just that account from the phone and scan its transfer QR in tiger2AF. The vault checks the site's server time when unlocked online.

Expand the backup-code section to import a Google backup-code TXT file or paste one code per line. The file is parsed locally. Codes are encrypted with the vault and included in plaintext JSON exports. Remove a used code from its row and save.

**Before upgrading** from the old password-account version, export the existing keys as JSON. Sign in to tiger2AF with Google and import the backup into your vault. Exported backups include plaintext keys and should be stored securely.

[Upstream project](https://github.com/anduinnn/2fa) · [MIT License](LICENSE)
