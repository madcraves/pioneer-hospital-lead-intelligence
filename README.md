# Pioneer Billing – Hospital Lead Intelligence

Windows-first Electron desktop MVP. Local SQLite storage; no cloud login required.

## Included in this starter
- CMS Hospital General Information import attempt (public CMS dataset, no API key configured)
- Local SQLite database with facility-ID upsert/deduplication
- Search by hospital, city, ZIP and CMS facility ID
- State and hospital-type filters
- CSV export
- Import-run status and local persistence

## Requirements
- Windows 10/11
- Node.js 20 or 22
- Internet access for first CMS import

## Run
```powershell
npm install
npm start
```

## Build installer
```powershell
npm run dist
```
The installer is generated under `release/`.

## Important implementation notes
1. The CMS public dataset is the initial authoritative source. The import adapter is isolated in `src/main.cjs`; validate the live API response before production rollout because CMS can change response envelopes and field names.
2. This MVP does not yet claim to collect every US hospital: CMS Hospital General Information covers hospitals registered with Medicare. Non-Medicare, specialty and other hospital categories require additional public-source adapters and reconciliation.
3. Direct emails, named executives, bed counts, and revenue-cycle contacts are not part of the initial guaranteed dataset. Add them only from public, attributable sources and retain source URL, capture date and verification status.
4. Back up `%APPDATA%/pioneer-hospital-lead-intelligence/data/pioneer-hospitals.sqlite` before upgrades.
5. `better-sqlite3` is a native module and is rebuilt for Electron during install. If install fails, run `npx electron-rebuild -f -w better-sqlite3`.
6. This is an MVP starter, not a signed production installer. Code signing, auto-update hosting, full source reconciliation, NPPES enrichment, and automated tests remain before production release.