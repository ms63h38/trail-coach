# Trail Coach 3.0 — technical review and release checklist

## Baseline
Production main at `3ae6909bb1fc953ef3c67d3409190be4394f303d` (2.7.0, 10 Sep 2026) was decoded and matched to its 17 GitHub payload parts. The project attachments still referenced 2.6.0; they were not used as the development source. The existing app had 270 unique static IDs and 316 unique function declarations. Release 3.0 supersedes the proposed intermediate 2.8 stabilization release.

## Findings and corrections
| Finding in 2.7 | 3.0 change |
| --- | --- |
| Base64/gzip runtime loading with duplicated payload directories, historical hotfix modules and one-time repair workflows | Transparent static `index.html`, `app.css`, `app.js`, isolated pure `health.js`, versioned assets. Old artifacts remain recoverable in Git history, not in new release. |
| Weekly interval included the following Monday | Inclusive Monday–Sunday, no double count. |
| Freshness compared to most recent wellness record instead of today's date | Calendar-day age, no score based only on old or subjective signals. |
| `sportFamily` expected strings while verification passed objects | Handles both. Read-back verifies sport family, name, date and duration. |
| Similar workouts could be selected for PUT by fuzzy name | Stable ID / explicit server ID / unique exact date + sport + name only; ambiguity is rejected. |
| Multiple concurrent publish attempts possible | Single-flight guard and disabled controls during write/read-back. |
| API calls lacked timeout; malformed 200 responses could erase arrays | 25-second timeout and validated array responses. |
| Imported CoachPlan accepted invalid dates/sports/lengths and duplicates | Whole-file validation before replacing the local plan, safe rejection of ambiguous event matches. |
| Wellness snapshot primarily latest/aggregate, not daily history | Additive `health_history`, 365 calendar rows with per-day values and explicit missing markers, units, observed field aliases, source and coverage. |
| Historic chart connected missing values | Breaks lines at gaps and draws isolated points. |
| Cache deletion could delete unrelated cache IDs | Deletes only Trail Coach caches; private Intervals API responses never cached by the shell. |

## Data contract
Existing top-level snapshot schema `trailcoach-2026-27-coach-snapshot-v3`, requested CoachPlan schema and local preference/check-in keys remain unchanged. `app_version` is `3.0.0`. New `health_history.schema` is `trailcoach-health-history-v1`. It exports the last 365 calendar days, including `null` for missing values, 24 normalized fields, source field names, per-field date/latest/age and 7/28/90/180/365-day statistics. Original wellness values remain available in the raw export. Sleep seconds → hours; HRV rMSSD and SDNN kept separate. Local daily BP has `manual_local` provenance and never overwrites Intervals BP. Actual Intervals loaded range is stated (select 90/180/365 in Settings). `null` is not zero. No Apple Health API is used; Safari PWA cannot directly use native HealthKit. No clinical BP interpretation is included.

## Tests
Local: Node syntax checks, 15 regression tests (history normalization and gaps, BP validation/provenance, legacy snapshot contract/absence of mock credential, stale data, week boundary, exact sport matching and publish verification/concurrency). Real production endpoint calls are not made by automated tests. Browser suite uses WebKit / iPhone 13 viewport and synthetic Intervals API responses, downloads JSON, exercises all five tabs and four narrow viewport widths; cached shell tested independently with a simulated origin outage. The quality gate runs on the release branch / pull request. Real iPhone Safari / installed PWA acceptance is still required; an emulated viewport is not a physical iPhone test.

## Release procedure
1. Review the release branch / PR and verify CI is green, including WebKit test. If CI cannot run, do not claim browser tests passed.
2. Before merging, review exports and publish confirmation flow using a staging host or local HTTP server; never use live Intervals write operations during tests. Verify legacy app's keys remain under the same origin. On a real iPhone, test adding to Home Screen, screen safe areas, data sync, file export + share sheet, returning foreground, and offline shell. Check actual availability of BP fields from user's Intervals profile (manual BP is optional).
3. Merge only after approval. Verify Pages build and actual installed app shows version 3.0.0. Keep baseline commit available for rollback. Existing 2.7 users retain local browser data on same origin, subject to Safari storage availability. Local manual BP data is not synced or backed up except via user export.
4. If rollback is needed, revert the release commit/merge and ensure a new service-worker cache namespace is used; confirm actual app shell refresh. Do not delete user storage.

## Remaining technical debt / decisions
- Application logic is now readable but still primarily in `app.js`; extracting more modules can be incremental after this release rather than a risky rewrite of the mature plan engine.
- Intervals and Garmin behavior outside mock fixtures needs real account verification. Real health availability varies by device/source; no invented metrics or data are filled in.
- The PWA shell can start offline, but synced wellness/activities are held in memory and require network on fresh launch. Local BP and existing preferences persist on-device only. No background fetch while closed or native HealthKit support is promised.
- Existing coach export may include health, activities and calendar details; no silent third-party transfer. Sharing is explicitly controlled by the user. An API key remains opt-in local storage as before; no key is embedded in the code.
