# Pioneer Billing – Hospital Lead Intelligence

Windows desktop application for researching US hospitals, clinics, medical groups and individual physician prospects. Version `0.3.4` adds a dedicated Official NPPES Registry workspace with separate filtered results and Excel export; live integrations and signed distribution still require release validation.

## What is implemented

- Electron desktop shell with context isolation, sandboxed renderer, restrictive Content Security Policy, IPC sender checks, and single-instance lock.
- Local SQLite database for CMS Hospital General Information records.
- Live CMS Hospital General Information CSV discovery from the official dataset page (with a verified current-file fallback when the page omits its download link), robust CSV parsing, field normalization, validation, transactional upserts, import history, state/type/search filters, paginated CRM browsing, complete filtered CSV and Excel-compatible `.xls` workbook exports, and full-result Google Sheets sync.
- Dedicated Official NPPES Registry workspace for targeted clinic/center organizations and individual physicians by state, optional city, and specialty. Results are shown in their own paginated table, filtered independently from the CMS hospital workspace, and can be exported separately to an Excel-compatible `.xls` workbook. Type 1 individual and Type 2 organization NPIs are normalized to practice records with public practice phone numbers and deduplicated by NPI.
- Local lead pipeline statuses (New, Qualified, Contacted, Meeting Booked, Proposal Sent, Won, Lost) and notes for CMS/NPPES records.
- User-triggered SQLite online backup and restore, with integrity/schema validation, automatic pre-restore backup, and rollback protection.
- Official Google Places API (New) live healthcare search for hospitals, independent clinics, medical offices and doctors, with secure-at-rest API-key storage through Windows `safeStorage`.
- Google Maps result display and Google Maps deep links. Place IDs are captured automatically and deduplicated across searches; only Place IDs are persisted, not Google Places content.
- Google Places response fields are transient: Maps names, addresses, phone numbers, websites, and other Places content are not written to the CRM database or CSV export.
- Deterministic unit tests for CMS CSV discovery/parsing, CMS/NPPES normalization, database restore validation, Google Sheets upsert batching, and JavaScript syntax. Live CMS and NPPES smoke tests run separately from the unit suite.
- Windows NSIS installer configuration, CI tests/security audit, and GitHub Releases-based automatic update checks for packaged builds. The desktop header includes a manual **Check for updates** action and a restart/install action after a newer build downloads.

## Data coverage and limitations

The CMS Hospital General Information dataset lists hospitals registered with Medicare (currently about 5,435 records and 38 columns). It is not a complete census of every US hospital. NPPES adds organizations with hospital-related taxonomy descriptions, but NPI issuance does not verify licensing, accreditation, or current operation. NPPES API queries are limited to 1,200 results per state query; any cap or state failure is reported. Results from CMS and NPPES may overlap and are not yet fully entity-resolved. Do not represent the combined dataset as a guaranteed complete census.

Google Places Text Search is a live discovery feature, not a bulk lead-export source. Google Places content is not persisted or exported by this app. Only exempt Google Place IDs may be saved. Google documents a maximum of 60 Text Search results across all pages for a query, subject to change. Use a focused query such as `family doctors in Austin, Texas`, `independent clinics in Phoenix, Arizona`, or `hospitals in Dallas, Texas`, and review the results in the live view.

## Automatic updates

Packaged Windows builds check the public GitHub Releases feed and download updates in the background. Tagged releases are published by GitHub Actions. A trusted code-signing certificate and signed installer verification are still required for a professional Windows distribution experience.

## Google Sheets CRM sync

The desktop app can sync all filtered local CMS/NPPES CRM records to a spreadsheet you own. It uses Google OAuth 2.0 with the Sheets scope; it does not require a service-account key or a backend server.

1. In Google Cloud Console, create/select a project and enable **Google Sheets API**.
2. Configure the OAuth consent screen. If the app is in Testing mode, add the Google account you will connect as a test user.
3. Create an OAuth 2.0 Client ID with application type **Desktop app**. Do not create a Web application client.
4. In the app, open **Settings → Google Sheets CRM Sync**. Enter the Desktop Client ID, client secret, and the full Google Sheet URL; save securely.
5. Select **Connect Google account** and approve the Sheets permission in the browser.
6. Select **Sync records to Sheet**. A blank sheet receives a Pioneer Billing header row. Existing rows are updated by Hospital ID, new IDs are appended, and duplicate IDs within the same CRM sync batch are skipped.

The OAuth client secret and refresh/access tokens are encrypted using Windows secure storage and are not committed to the repository. The OAuth flow uses a loopback callback on 127.0.0.1 and PKCE. Keep the spreadsheet private and share it only with authorized staff. The CRM table displays 200 records per page, while CSV/Excel export and Google Sheets sync process all records matching the current filters (not just the visible page). Google Places live-search details are deliberately excluded. The sync is an ID-based upsert: existing hospital rows are updated in place and new hospital IDs are appended. It does not delete rows from the spreadsheet.

## Google Maps setup

1. Open Google Cloud Console and select/create a project.
2. Enable **Places API (New)** and configure billing.
3. Create an API key and restrict it to Places API (New).
4. Set API quotas and budget alerts in Google Cloud Console.
5. In the app, open **Settings**, paste the key, and select **Save securely**.
6. Open **Google Maps Search** and query hospitals, clinics or doctors, for example, `family doctors in Austin, Texas` or `independent clinics in Phoenix, Arizona`. For NPPES, choose Clinics or Individual Doctors, a state, optional city, and physician specialty, then search. NPPES results are saved to the CRM by unique NPI.

The app encrypts the key at rest using Windows secure storage. This is not a substitute for a server-side credential broker: a credential used by a desktop app can potentially be extracted by a sufficiently privileged local user. Restrict the key to the required API and set conservative quotas. The Places search field mask includes phone and website fields, which can trigger higher-priced Places SKUs; review current Google Maps Platform pricing before use.

## Install and run from source

Requirements: Windows 10/11 x64, Node.js 20 or 22, and internet access for data imports/API searches.

```powershell
npm install
npm start
```

## Run tests and build the installer

```powershell
npm test
npm run test:live
npm run dist
```

The NSIS installer is generated under `release/`. CI runs tests and builds a Windows installer artifact on pushes and pull requests. Code signing, trusted update hosting, and end-to-end validation on a clean Windows machine are still required before a public production rollout.

## Local data and backup

Use **Backup database** to create a consistent SQLite backup. **Restore database** validates the selected file, creates an automatic pre-restore backup, and restores the selected database. Keep backup files in a secure location.

The SQLite database is stored under Electron's application user-data directory in `data/pioneer-hospitals.sqlite`. Back up the database before reinstalling or changing machines. The encrypted Google API key is stored separately in the same user-data directory and is not part of the repository or database export.

## Security and production checklist

- Keep API keys out of Git, issue reports, and screenshots.
- Restrict the Google key to Places API (New); configure quotas and budget alerts.
- Validate the current CMS dataset page and linked CSV against the live dataset after CMS publishing changes.
- Add additional authoritative registries for non-Medicare hospitals and verify coverage across all 50 states.
- Add end-to-end tests for actual Google OAuth and Sheets API behavior, database migration/restore transactions, and clean-machine installer/updater behavior.
- Sign the Windows installer and configure a trusted update feed before distributing automatic updates.
- Publish accessible Terms of Use and Privacy Policy pages that incorporate Google Maps Platform terms/privacy requirements.
- Review Google Maps Platform terms and attribution requirements before each release.

## Sources

- CMS Hospital General Information: https://data.cms.gov/provider-data/dataset/xubh-q36u
- Google Places API (New) overview: https://developers.google.com/maps/documentation/places/web-service/op-overview
- Google Places Text Search: https://developers.google.com/maps/documentation/places/web-service/text-search
- Google Places policies: https://developers.google.com/maps/documentation/places/web-service/policies
