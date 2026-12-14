# CASEVAC — Web Admin Dashboard (MVP, demo mode)

Administrative web app for the CASEVAC Digital Evacuation Program: register soldiers (patient identities),
medics, doctors and other personnel, issue opaque QR wristband identifiers, and manage medical teams.

> **Demo build.** Authentication is mocked, data lives in a local JSON file, and only fictional records may be
> used. Nothing here is approved for real personnel or medical data. Clinical care, incidents and handover live
> in the mobile app (`../CasevacMobile`), not here.

## Quick start (Windows / PowerShell)

```powershell
cd "E:\vedic vaibhav\casevac\admin-dashboard"
npm install
# .env.local already exists on the development machine; elsewhere:
copy .env.example .env.local   # then set CASEVAC_SESSION_SECRET and DEMO_ADMIN_PASSWORD
npm run issuer:keygen           # once: development QR signing key → .env.local
npm run dev                     # http://localhost:3000
```

Sign in with `DEMO_ADMIN_ID` / `DEMO_ADMIN_PASSWORD` from `.env.local`.
Settings → **Load fictional sample records** fills an empty store with demo data.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` / `npm start` | Production build / serve |
| `npm run typecheck` | TypeScript (strict) |
| `npm run lint` | ESLint |
| `npm test` | Service-layer and QR signing tests (Vitest, temp data files) |
| `npm run issuer:keygen` | Generate a development Ed25519 QR issuer key into `.env.local` (`-- --force` to rotate) |
| `npm run mobile:provision` | Write the trusted public key + demo identity directory into `../CasevacMobile/src/provisioning` |
| `npm run card:keygen` | Generate development NFC card master keys into `.env.local` (`-- --force` to rotate) |
| `npm run card:writer` | Start the NFC card writer for the USB reader on this PC (`-- --simulate` without hardware) |

## NFC patient cards (USB writer)

A soldier's profile has an **NFC patient card** panel. It writes a MIFARE DESFire EV3 8K card holding the same
signed credential as the QR, plus an empty record log that medic tablets read and add to offline. Card format:
`../CasevacMobile/CASEVAC_DOCS/NFC_CARD_FORMAT.md`.

**How the dashboard reaches the USB reader.** A browser cannot talk to a USB smart-card reader, so a small program,
the *card writer*, runs on the admin PC next to the browser:

```text
browser (dashboard page)
  ├─ server action ──▶ dashboard server: checks the soldier, derives THIS card's keys from the master keys
  ├─ POST /issue ────▶ card writer (http://127.0.0.1:47121) ─ PC/SC ─▶ ACR122U ─ NFC ─▶ card
  └─ server action ──▶ dashboard server: marks the card ACTIVE, audit log
```

* The card writer listens on `127.0.0.1` only and answers only the dashboard origin (`http://localhost:3000`,
  `http://127.0.0.1:3000`, plus `CASEVAC_DASHBOARD_ORIGIN`). It talks to the reader through Windows' Smart Card
  service (`winscard.dll`, via `koffi`; no build tools needed).
* Master keys stay on the server. Each write job carries only the keys of that one card, and runs only when that
  same card (by UID) is on the reader. Tablets later receive the read and append master keys at sign-in, never the
  keys that change a card's identity.

**Set up once on the issuing PC**

1. Plug in the ACS ACR122U. If Windows' own driver does not work, install the ACS driver from acs.com.hk.
2. `npm run card:keygen` and restart the dashboard (Settings shows the key version).
3. `npm run card:writer` in a second terminal and leave it running.
4. Open a soldier's profile → place a blank DESFire EV3 card on the reader → **Write NFC card**.

`npm run card:writer -- --simulate` runs the same flow against a simulated card, for demos without hardware.

## Pages

| ID | Route | Purpose |
| --- | --- | --- |
| D01 | `/login` | Demo administrator sign-in |
| D02 | `/dashboard` | Live counts, recent registrations, pending actions, activity |
| D03 | `/personnel` | Search & filter (type, role, unit, status) |
| D04 | `/register/soldier` | Register soldier → Patient ID + QR |
| D05 | `/personnel/[id]` | Profile, QR card, print/download, reissue, revoke, history |
| — | `/personnel/[id]/edit` | Edit permitted fields (service number locked) |
| D06 | `/register/staff` | Medic / doctor / other personnel with role & team |
| D07 | `/teams`, `/teams/[id]` | Create teams, leader, members, activate/deactivate |
| D08 | `/qr` | All QR records, awaiting wristband, revoked, soldiers without QR |
| D09 | `/roles` | Role definitions and permission matrix |
| D10 | `/settings` | System status, mobile integration, demo data, sign out |
| — | `/print/qr/[credentialId]` | Printable wristband label (display ID + QR only) |
| — | `/api/qr/[credentialId]/png` | QR PNG download (session required) |
| — | `/api/integration/identity-directory` | Demo directory export (session required) |

## Architecture

```text
src/
  app/                 Next.js App Router pages, server actions, route handlers
    (dashboard)/       Session-protected pages (layout calls requireAdmin)
    actions/           Server actions — thin: auth check → service → redirect/state
  components/          UI primitives, forms, app shell, QR image
  lib/
    domain/            Types, roles/permissions, validation, ID + QR payload format
    data/              Repository interface + demo JSON-file implementation
    services/          Business rules (personnel, identity/QR, teams, stats, directory)
    auth/              Demo session (HMAC-signed HTTP-only cookie)
tests/                 Vitest service tests
```

* **Identity model.** `Person.id` is a random UUID; `displayId` (PAT-/MED-/DOC-/STF-00001) is for humans.
  QR credentials are separate records with their own 128-bit random token, version and status, so wristbands can
  be reprinted, replaced or revoked without changing the person. Only one ACTIVE credential per soldier.
* **QR payload v2:** `CASEVAC:2:P:<keyId>:<credentialId>:<patientId>:<version>:<issuedAt>:<Ed25519 signature>`
  — no name, service number, contact or medical data. Signed server-side with the issuer key from `.env.local`;
  issuance fails rather than producing an unsigned QR. Legacy `CASEVAC:1:<token>` codes must be reissued.
  See `INTEGRATION.md`.
* **Persistence:** `CASEVAC_DATA_SOURCE=demo-file` → `.data/casevac-demo-db.json` (server-side, git-ignored,
  atomic writes, in-process lock). A PostgreSQL/API implementation plugs in behind `lib/data/repository.ts`.
* **Casualty records:** `/records` shows the events tablets push to `/api/mobile/sync/push`, put together per
  evacuation by `lib/services/casualty-record-service.ts` (newest version of each form; nothing stored or changed).
  `lib/clinical/` reads the tablet's forms and body-chart marks; keep it in step with `CasevacMobile`.
* **Audit:** every change appends an `AuditEvent` (IDs only); `setAuditSink()` is the hook for a central service.
* **Next.js 16 note:** `cacheComponents` is disabled on purpose (fully dynamic, session-gated app).

## Known limitations

* Demo authentication: one configured admin account; no per-user accounts, MFA, lockout or role-based sign-in.
* JSON file store: unencrypted, single-process, no backups — fictional data only.
* Tablet sync needs the PostgreSQL data source. A tablet downloads identities only at an online sign-in, so a newly
  registered soldier reaches it after the medic signs out and in again. The dashboard shows what has arrived
  (Casualty Records); it cannot see forms a tablet has not sent yet.
* The QR issuer key is a development key in `.env.local`. Production needs a protected signing service (HSM/KMS).
* Professional registration details are recorded but not verified. No sign-in credentials are issued to staff.
* NFC cards are written and verified in software against a simulated card; the USB reader path is untested until
  the hardware arrives. The card's top-level (PICC) master key is left at the factory default for now, so DESFire
  tools could wipe a card (not read it). Locking it needs legacy DES authentication — see NFC_CARD_FORMAT.md §9.
* Role changes between medic / doctor / other categories require a new registration (display IDs are permanent).

## Online copy for testing (Render + Neon)

1. Create a PostgreSQL 18 project at Neon and put its connection string in `.env.cloud` as `CLOUD_DATABASE_URL=…`.
2. `npm run cloud:setup` creates the app role, applies the migrations, copies the local data (only into an empty
   database) and writes `.env.render`. Both files hold secrets and are ignored by git.
3. At Render create a Web Service from this repository: root directory `admin-dashboard`, build command
   `npm ci --include=dev && npm run build`, start command `npm run start`, health check path `/api/mobile/health`, and
   the contents of `.env.render` as environment variables.

Free Render services sleep after 15 minutes without use and take about a minute to wake.
