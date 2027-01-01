# Release Checklist & Monitoring Guide

> **Important (Manual Publishing):** Publishing inside **Google AI Studio is manual**. There is **no automatic CI/CD pipeline** inside AI Studio — every code edit, test, build check, and publish action must be run and verified manually before you publish a new version.

---

## 1. Monitoring & Honest Limits

### Where to Check Usage & Traffic
- Open the **AI Studio Analytics** tab to view basic traffic and app usage trends.
- Inside the running app, open **Admin → Status** (or request `GET /api/health`) to check:
  - App loaded state
  - Online / offline connection state
  - Current server check timestamp
  - Boolean flags showing which environment variables are configured (**never** prints secret values)
- Runtime React crashes are caught by `ErrorBoundary` (`src/components/ErrorBoundary.tsx`), showing a clean recovery card (**"Something went wrong"**, **"Reload Page"**, **"Back to Home"**) instead of a white screen.

### Honest Limits
- **AI Studio Analytics does NOT replace full production monitoring.**
- There is **no built-in real-time server error tracking, SMS/email crash alerting, or automated uptime monitoring** inside AI Studio.
- If your app grows into high-traffic business use, consider adding an external uptime check against `/api/health` and a dedicated error tracker outside AI Studio.

---

## 2. Pre-Publish Checklist (Run Manually Every Time)

- [ ] **Build & tests pass cleanly**
  - Run `npm test` — confirm all tests pass.
  - Run `npm run build` — confirm zero TypeScript (`tsc --noEmit`) or Vite build errors.
- [ ] **Customer browse test (no login required)**
  - Open the app in an incognito/private browser window on both **mobile** and **desktop**.
  - Confirm **Discover**, **Store**, **Cookbooks**, **Course**, and **Saved** load with no login prompt and zero broken images or console errors.
- [ ] **WhatsApp & Inquiry flow test**
  - In **Saved → Shopping List**, add an ingredient and confirm **Share List on WhatsApp** opens a valid `wa.me` share link.
  - In **Store**, submit a test inquiry (wait 2+ seconds after loading) and confirm it succeeds cleanly without showing any raw error codes.
  - Confirm submitting a form in under 2 seconds triggers the polite wait message.
- [ ] **Admin login & logout test**
  - Visit `/admin` and sign in with your authorized admin email/password.
  - Confirm **Catalog**, **Orders**, **Inquiries**, **Settings**, **Audit Logs**, and **Status** load properly.
  - Confirm a non-admin account sees **"Access denied"** (cannot read orders/inquiries or edit catalog).
  - Click **Sign Out** and verify the admin dashboard closes immediately.
- [ ] **Published Firestore Security Rules check**
  - Confirm `firestore.rules` has your **real Firebase Admin UID** replacing `ADMIN_UID_HERE`.
  - Confirm the latest `firestore.rules` are published in the Firebase Console (not just saved locally).
- [ ] **Zero secrets in browser code**
  - Confirm `GEMINI_API_KEY`, `TURNSTILE_SECRET_KEY`, `ADMIN_VERIFY_TOKEN`, and all other private keys exist **only** in AI Studio **Settings → Secrets** / server `process.env` — never in `src/` or any `VITE_*` variable.
  - Confirm **Admin → Status** and `GET /api/health` display only `true`/`false` booleans, never key values.

---

## 3. GitHub Backup Steps (Safe History)

Keep your own private backup outside AI Studio before major updates:

1. **Export/download** your project from Google AI Studio (or connect GitHub via the AI Studio **GitHub** panel if enabled for your workspace).
2. Create a **Private** repository on GitHub (never commit `.env` or secret keys).
3. Push the exported code locally:
   ```bash
   git init
   git add .
   git commit -m "chore: verified release backup"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-private-repo>.git
   git push -u origin main
   ```
4. Double-check on GitHub that `.env`, service account JSON files, and API keys are **not** in the repository.

---

## 4. Rollback Steps & Database Warning

### Saving a Version Checkpoint
- Before making any major change, **save a version checkpoint / commit** in your GitHub backup (e.g., tag it `v1.0-stable` or create a branch `backup-before-<change>`).
- In AI Studio, keep track of the last working published version before publishing new edits.

### Restoring an Older Version
1. Check out the last known good commit/tag from your private GitHub repo (or restore the previous saved version inside AI Studio).
2. Re-run `npm test` and `npm run build` to confirm it builds cleanly.
3. **Manually re-publish** the restored version inside AI Studio.
4. Immediately verify **Customer Browse**, **Store**, `/admin`, and `/api/health`.

### CRITICAL WARNING: Code Rollback Does NOT Roll Back Data
> **Rolling back app code does NOT roll back Firestore or database data.**
> Any catalog items edited/deleted, orders created/updated, inquiries received, settings changed, or local SQLite/browser data saved after the checkpoint **will stay changed** even if you restore older app code.
>
> **Always back up database data separately before risky changes or schema updates** (for example, export Firestore collections or document snapshots in Firebase Console / Google Cloud before modifying data structures or running bulk deletes).
