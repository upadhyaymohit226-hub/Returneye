# Returneye

A lightweight return tracker built with static HTML and vanilla JavaScript. The browser talks directly to Neon through its Data API; GitHub Actions removes records older than 45 days.

## Set up Neon

1. Create a Neon project and database.
2. Enable the Neon Data API and Neon Auth for the project/branch.
3. In the Neon SQL Editor, run [`database/secure_returns.sql`](./database/secure_returns.sql) once. It intentionally deletes all existing return rows, then configures account ownership, least-privilege grants, and row-level security. This matches the requested fresh start. Do not rerun it after users begin saving new returns.
4. Open `app.js` and set `CONFIG.authUrl` (from **Settings → Better Auth → Project Info**) and `CONFIG.apiBaseUrl` (the Data API URL ending in `/rest/v1`). Returneye provides email/password sign-in and account creation through Neon Auth, then uses the signed-in session JWT for Data API requests. No anon key or database secret is stored in the browser.

Each return is assigned by the database to the signed-in Neon account ID (`auth.user_id()`); users sign in with their email, but ownership does not depend on a changeable email string. RLS is the security boundary and restricts reads and writes to that account.

Returneye stores condition values as `good`, `bad`, or `used`. Changing these choices does not rewrite existing rows; update old condition values separately if needed.
Issue choices are Wrong item, Quality issue, Logistics damage, and No issue.

## Use Returneye

- **Scan** opens the phone-camera barcode scanner. ZXing is loaded from jsDelivr with an esm.sh fallback and prioritizes common shipping barcode formats. You can also enter a tracking number manually. A number is checked against your own returns, and nothing is saved until you choose a condition and issue and press **Save return**. **Cancel return** abandons the in-progress entry without creating a row. Duplicate tracking numbers show “Already received”.
- **Home** shows the data, with tracking-number search, Good/Bad/Used condition filters, date-range filters, date sorting, and the latest 20 records.

## Deploy

Returneye is a static HTML/JavaScript app and can be deployed from this repository to Vercel or GitHub Pages. Use the published HTTPS URL; camera access and installation require HTTPS (localhost is allowed for development).

## Install on Android

After Vercel finishes deploying the latest commit, open the HTTPS site in Chrome on your Android phone. Open the browser menu and choose **Install app** or **Add to Home screen**. Returneye opens from its home-screen icon in a standalone window. The app still uses the website and requires an internet connection; it does not cache sign-in or return data for offline use.

## Configure cleanup

In the repository, open **Settings → Secrets and variables → Actions** and add the `NEON_DATABASE_URL` secret using the database connection string for the same Neon database. Do not put this connection string in `app.js`.

The workflow at `.github/workflows/cleanup.yml` runs daily and can also be started from **Actions → Clean up old returns → Run workflow** (`workflow_dispatch`). It executes:

```sql
DELETE FROM returns WHERE created_at < NOW() - INTERVAL '45 days';
```
