# Pioneer Billing – Hospital Lead Intelligence

Windows desktop application for researching US hospitals, clinics, medical groups and individual physician prospects. Version `0.3.4` adds a dedicated Official NPPES Registry workspace with separate filtered results and Excel export; live integrations and signed distribution still require release validation.

## What is implemented

- Electron desktop shell with context isolation, sandboxed renderer, restrictive Content Security Policy, IPC sender checks, and single-instance lock.
- Local SQLite database for CMS Hospital General Information records.
- Live CMS Hospital General Information CSV discovery from the official dataset page (with a verified current-file fallback when the page omits its download link), robust CSV parsing, field normalization, validation, transactional upserts, import history, state/type/search, source and last-checked freshness filters, paginated CRM browsing, complete filtered CSV and Excel-compatible `.xls` workbook exports, and filtered local CRM exports.
- Dedicated Official NPPES Registry workspace for targeted clinic/center organizations and individual physicians by state, optional city, and specialty.
- Official CMS Doctors & Clinicians National Downloadable File API integration for individual Medicare-enrolled clinicians. Search by state and primary specialty; normalize NPI, name, credential, practice address, phone, ZIP and specialty into the same local CRM, preserving existing contact email and website fields. Queries are paginated and capped at 20,000 rows per search; narrow by city when needed. Results are shown in their own paginated table, filtered independently from the CMS hospital workspace, and can be exported separately to an Excel-compatible `.xls` workbook. Type 1 individual and Type 2 organization NPIs are normalized to practice records with public practice phone numbers and deduplicated by NPI.
- Local lead pipeline statuses (New, Qualified, Contacted, Meeting Booked, Proposal Sent, Won, Lost) and notes for CMS/NPPES records.
- User-triggered SQLite online backup and restore, with integrity/schema validation, automatic pre-restore backup, and rollback protection.
- Official Google Places API (New) Google Maps Data Extractor with category, keyword and location filters for hospitals, independent clinics, medical offices and doctors, with secure-at-rest API-key storage through Windows `safeStorage`.
- Google Maps result display and Google Maps deep links. Place IDs are captured automatically and deduplicated across searches; repeat place IDs are hidden. Only Place IDs are persisted, not Google Places content.
- Google Places response fields are transient: Maps names, addresses, phone numbers, websites, and other Places content are not written to the CRM database or CSV export.
- Deterministic unit tests for CMS CSV discovery/parsing, CMS/NPPES normalization, database restore validation, and JavaScript syntax. Live CMS and NPPES smoke tests run separately from the unit suite.
- Windows NSIS installer configuration, CI tests/security audit, and GitHub Releases-based automatic update checks for packaged builds. The desktop header includes a manual **Check for updates** action and a restart/install action after a newer build downloads.

## Data coverage and limitations

The CMS Hospital General Information dataset lists hospitals registered with Medicare (currently about 5,435 records and 38 columns). It is not a complete census of every US hospital. NPPES adds organizations with hospital-related taxonomy descriptions, but NPI issuance does not verify licensing, accreditation, or current operation. NPPES API queries are limited to 1,200 results per state query; any cap or state failure is reported. Results from CMS and NPPES may overlap and are not yet fully entity-resolved. Do not represent the combined dataset as a guaranteed complete census.

CMS Doctors & Clinicians is not a complete census of all US physicians: it covers clinicians meeting CMS publication criteria and its file contains multiple rows per clinician across enrollments and practice addresses. The current CRM deduplicates this source by NPI, so one practice location is retained per physician. The CMS API search requires a state and primary specialty and is capped at 20,000 rows for safety. CMS clinician data does not provide email addresses or official practice websites; those are discovered separately from public clinic websites and Google Places website matching.\n\nGoogle Places Text Search powers the live Google Maps Data Extractor. It is a discovery feature, not a bulk lead-export source. Google Places content is not persisted or exported by this app. Only exempt Google Place IDs may be saved. Google documents a maximum of 60 Text Search results across all pages for a query, subject to change. Choose a healthcare category, enter a US city/state and optional specialty keywords, then review only newly discovered place IDs in the live view. Google Places content is transient and is not available for bulk export or CRM storage.

## Automatic updates

Packaged Windows builds check the public GitHub Releases feed and download updates in the background. Tagged releases are published by GitHub Actions. A trusted code-signing certificate and signed installer verification are still required for a professional Windows distribution experience.

## Google Maps Data Extractor setup

1. Open Google Cloud Console and select/create a project.
2. Enable **Places API (New)** and configure billing.
3. Create an API key and restrict it to Places API (New).
4. Set API quotas and budget alerts in Google Cloud Console.
5. In the app, open **Settings**, paste the key, and select **Save securely**.
6. Open **Google Maps Data Extractor** and query hospitals, clinics or doctors, for example, `family doctors in Austin, Texas` or `independent clinics in Phoenix, Arizona`. For NPPES, choose Clinics or Individual Doctors, a state, optional city, and physician specialty, then search. NPPES results are saved to the CRM by unique NPI.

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
- Add end-to-end tests for actual Google OAuth API behavior, database migration/restore transactions, and clean-machine installer/updater behavior.
- Sign the Windows installer and configure a trusted update feed before distributing automatic updates.
- Publish accessible Terms of Use and Privacy Policy pages that incorporate Google Maps Platform terms/privacy requirements.
- Review Google Maps Platform terms and attribution requirements before each release.

## Sources

- CMS Hospital General Information: https://data.cms.gov/provider-data/dataset/xubh-q36u
- Google Places API (New) overview: https://developers.google.com/maps/documentation/places/web-service/op-overview
- Google Places Text Search: https://developers.google.com/maps/documentation/places/web-service/text-search
- Google Places policies: https://developers.google.com/maps/documentation/places/web-service/policies
