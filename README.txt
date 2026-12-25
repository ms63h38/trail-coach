TRAIL COACH 3.0.0 — iPhone PWA
Build: 2026-12-25

This version replaces the 2.7 compressed runtime with directly editable HTML, CSS and JavaScript. No build step, framework, third-party runtime CDN, or server is required. Install from Safari using Add to Home Screen / Open as Web App.

NEW
- Today: new health briefing, latest dated HRV, resting pulse, sleep and paired BP, plus interactive weekly activity strip.
- Analysis: Health Studio with 7 / 28 / 90 / 180 / 365-day charts, date cursor, measurement coverage, explicit gaps, and separate manual blood pressure markers.
- Manual BP: optional dated local measurements, validation, replace/delete; no write to Intervals.
- Coach Snapshot and raw data export include the new additive health_history object. Health-only JSON export and iOS file-share support are available; fallback download remains.
- Recovery freshness is relative to today's calendar date. No composite score without a current objective wellness signal. BP is not part of the score.
- Week windows no longer include the following Monday. Sport verification now handles objects properly. Publishing is single-flight, uses stable identity and exact matching, and requires read-back including planned duration. Invalid payloads do not silently erase data. Network requests time out.
- Versioned static PWA shell; offline app shell only, not cached private Intervals responses. Existing local storage keys and CoachPlan schema retained.

DATA
Intervals.icu remains the source for synced health/training. Trail Coach does not read Apple Health / HealthKit directly. The app displays measurements, not clinical advice. Manual BP entries stay on that device and are included separately in explicitly requested exports. Health files contain sensitive information; share intentionally.

DEVELOPMENT
Serve from a static HTTP server at repo root (e.g. python3 -m http.server 8000). App source: index.html, app.css, app.js, health.js. No build needed.
Run: node --check app.js && node --check health.js && node --check sw.js && node --test tests/core.test.cjs
Browser suite: npm install --no-save playwright@1.51.1; npx playwright install webkit; node tests/browser.cjs
More details and release checklist: TECHNICAL_REVIEW.md.
