# Returneye

A lightweight return tracker built with static HTML and vanilla JavaScript. The browser talks directly to Neon through its Data API; GitHub Actions removes records older than 45 days.

## Set up Neon

1. Create a Neon project and database.
2. In the SQL Editor, create the table and index:

   ```sql
   CREATE TABLE returns (
     id bigserial PRIMARY KEY,
     tracking_number text NOT NULL,
     condition text,
     issue text,
     claim_raised boolean DEFAULT false,
     created_at timestamptz DEFAULT now()
   );
   CREATE INDEX returns_tracking_number_idx ON returns (tracking_number);
   ```

3. Enable the Neon Data API and Neon Auth for the project/branch, and copy the REST base URL (including `/rest/v1`).
4. Open `app.js` and set `CONFIG.authUrl` (from **Settings → Better Auth → Project Info**) and `CONFIG.apiBaseUrl` (the Data API URL ending in `/rest/v1`). Returneye provides email/password sign-in and account creation through Neon Auth, then uses the signed-in session JWT for Data API requests. No anon key or database secret is stored in the browser.
5. Configure Data API roles/RLS so each authenticated user has only the required `SELECT`, `INSERT`, and `UPDATE` access to `returns`. Client-side authentication is not a substitute for server-side authorization.

Returneye stores condition values as `good`, `bad`, or `used`. Changing these choices does not rewrite existing rows; update old condition values separately if needed.
Issue choices are Wrong item, Quality issue, Logistics damage, and No issue.

## Use Returneye

- **Scan** opens the phone-camera barcode scanner. ZXing is loaded from jsDelivr with an esm.sh fallback and prioritizes common shipping barcode formats. A new scan is checked against existing tracking numbers before it is saved. Complete condition and issue to see the green received confirmation; duplicate tracking numbers show “Already received” and are not inserted again.
- **Home** shows the data, with tracking-number search, Good/Bad/Used condition filters, date-range filters, date sorting, and the latest 20 records.

## Deploy to GitHub Pages

Push the files to a GitHub repository, then open **Settings → Pages** and publish from the desired branch and folder (usually `/(root)`). Visit the published HTTPS URL and allow camera access. The scanner uses ZXing with the rear-facing camera preference for mobile browser compatibility; camera permission requires HTTPS (localhost is allowed for development).

## Install on Android

After deploying to GitHub Pages over HTTPS, open the site in Chrome on your Android phone. Open the browser menu and choose **Install app** or **Add to Home screen**. Returneye opens from its home-screen icon in a standalone window. The app still uses the website and requires an internet connection; it does not cache sign-in or return data for offline use.

## Configure cleanup

In the repository, open **Settings → Secrets and variables → Actions** and add the `NEON_DATABASE_URL` secret using the database connection string for the same Neon database. Do not put this connection string in `app.js`.

The workflow at `.github/workflows/cleanup.yml` runs daily and can also be started from **Actions → Clean up old returns → Run workflow** (`workflow_dispatch`). It executes:

```sql
DELETE FROM returns WHERE created_at < NOW() - INTERVAL '45 days';
```
