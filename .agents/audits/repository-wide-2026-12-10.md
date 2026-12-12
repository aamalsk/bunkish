# Bunkish repository-wide bug audit

- **Date:** 2026-12-10 (Asia/Kolkata).
- **Scope and filters:** Entire repository; ATTENDANCE_RELIABILITY, SECURITY and OTHER; Critical through Low; no finding limit. Audit only, no fixes.
- **Depth:** Cross-component source review plus synthetic integration, fault, boundary and lifecycle probes. This is broad coverage, not a claim of exhaustive correctness.
- **Revision / working tree:** `2a2c5a99cfc7bd7de74e274ea3fc1e50b509f251`; tracked and untracked Git status clean at entry. Application code, README and existing tests unchanged; only audit artifacts added under the ignored `.agents/audits/` directory. No commits or pushes.
- **Skill:** `.agents/skills/bug-audit/.agents/skills/bug-audit/SKILL.md`.
- **Findings:** BUG-001–BUG-011; 0 Critical, 4 High, 5 Medium, 2 Low. At the initial audit, ten were Confirmed and one was a Suspected security finding; all were OPEN with zero remediation attempts. Subsequent evidence and outcomes are recorded below.

## Coverage, prior findings and evidence

- Examined all authored production JavaScript: startup/mounting, fragments, navigation/back handling, timetable workflow/model/rendering, attendance/history/statistics, settings/semester lifecycle, autosave, portable validation, transaction journals, restore, folder switching and retained recovery changes. Traced controller state through queued storage and native connection identities.
- Examined all seven production Java classes: SAF grants/references/routing, read/write verification, native mutation boundaries, cleanup, archive bounds/CRC/path/UTF-8 handling, restore pickers, back handling and activity setup. Also reviewed manifest/build/Capacitor configuration, all HTML/CSS, existing test coverage and the native fixture providers. Inspected Capacitor's local bridge dispatch implementation where relevant.
- No previous audit reports were found in tracked Markdown or the local `.agents` tree. Existing `BUG-001` and `BUG-002` references in `tests/render-regressions.test.js` concern meridiem formatting and escaped-name rendering; both pass and are not duplicated here. IDs in this report are local to this report.
- Reviewed recent history, especially `8173de7` (transactional timetable/history reconciliation), `394fcd1` (foreground integrity checks), `3d1ab92` (recovery races), `085db1f` (selected-folder recovery), `8419cc5` (tracking boundaries), and HEAD's rendering fixes. BUG-001 is a confirmed interaction regression introduced by the foreground pause path in `394fcd1`, bypassing the snapshot handoff from `8173de7`; BUG-008 also follows the newly introduced foreground pause behavior.
- **Existing checks:** `npm test` exits successfully, reporting 24 file-level passes. Because this host's subprocess behavior obscures individual results, also ran `node --test --test-isolation=none`: **222 passed, 0 failed**. `npm run build -- --outDir /tmp/bunkish-audit-build`: passed; output stayed outside the repository.
- **Java checks:** Compiled `BackupArchive.java`, `StorageLocation.java` and their two existing JUnit test classes into `/tmp/bunkish-audit-java` using `javac` with cached JUnit 4.13.2. Ran `org.junit.runner.JUnitCore com.bunkish.app.BackupArchiveTest com.bunkish.app.StorageLocationTest`: **12 passed**. Classpath used cached JUnit and Hamcrest 1.3; no dependencies downloaded.
- **New evidence:** Run `node .agents/audits/repository-wide-2026-12-10-evidence.mjs` from the repository root. **P01–P10 pass**, asserting the defective behavior described below. These are historical audit probes, not permanent regression tests or fixes. They use real production JS with the existing DOM/Android bridge doubles and in-memory datasets. App probes depend on a Monday–Saturday run before 23:00; this pass ran on Thursday. P05 advances only the synthetic JavaScript clock. P10 models the native entry-count guard and does not execute SAF.
- **Performance:** `node benchmarks/storage-validation.js` completed the 1- and 10-semester cases: median rename CPU time ~43/392 ms; ~0.60/5.97 MB modeled validation reads per rename; foreground median ~1.9/10 ms. These use six-year histories per semester and are not device latency. The 100-semester case terminated with exit 139 before a result; cause unestablished, so no performance bug is asserted from that termination.

## Limitations and unexamined areas

- No physical device/emulator execution or rendered screenshot verification, including the 444 × 985 target, smaller screens, large fonts, keyboard/IME behavior, accessibility services or OEM WebViews. UI findings below establish controller/markup behavior, not measured visual layout.
- `./gradlew --offline --no-daemon :app:testDebugUnitTest` could not run: initially a read-only Gradle lock path, then after escalation a host networking error, “Could not determine a usable wildcard IP.” `adb devices -l` still failed after escalation because it could not bind its local listener. Consequently Android instrumentation, full APK build/lint and actual SAF/provider/fsync/permission/process-death behavior remain unverified. The pure Java checks above do not substitute for these.
- No real user data, destructive tests, network services or executable security payloads were used. Denied `.env`, `.env.*` and `.envrc` files were not read. No external dependency-advisory lookup or comprehensive third-party/native-library audit; package/build configuration was reviewed locally.
- Synthetic interleavings cover selected reproducible races, not every scheduler ordering. Physical power loss, storage exhaustion, provider faults, simultaneous external writers and long-running device performance were not reproduced. SAF's acknowledged lack of atomic compare-and-write remains a platform limitation, not a newly invented finding.

## [x] BUG-001 — Foreground validation drops a committed timetable update and resurrects removed attendance

- **Classification:** ATTENDANCE_RELIABILITY
- **Severity:** HIGH
- **Status:** RESOLVED
- **Confidence:** Confirmed
- **Attempts:** 1
- **Location:** `src/scripts/app.js:189,251`; `src/scripts/attendance/controller.js:269`.
- **Issue:** Foreground validation pauses attendance while a timetable save can still finish. `setTimetable(saved, committed)` discards the handoff when suspended; resume keeps the old timetable and history. A later capture can overwrite correctly reconciled attendance and restore a deleted class, producing durable incorrect totals.
- **Reproduction:** P02 holds a timetable save, triggers foreground validation, then releases it: storage/timetable show the renamed subject while attendance still shows the original. P05 removes a future class under the same interleaving: it is absent immediately after commit, then returns in persisted history when the synthetic clock crosses its start.
- **Suggested fix:** Retain/apply committed snapshots while rendering is paused, or settle saves before pausing and reload controller state before resuming. Verify removal and rescheduling across this interleaving and restart.
- **Related:** Interaction regression from `394fcd1` against `8173de7`; existing controller regression tests do not combine commit handoff with foreground pause.

- **Attempt 1 — 2026-12-12:** Started at `d4cb6f0`, clean, after BUG-002/BUG-005. Confirmed the suspended guard discarded successful `setTimetable(saved, committed)` handoffs while foreground revalidation waited on the storage queue. Before production edits, permanent integration regressions reproduced stale rename details and durable restoration of removed/rescheduled classes at their old start time. `src/scripts/attendance/controller.js` now accepts committed timetable/history/tracking snapshots while paused, retaining the existing render/capture suspension and destroyed-controller guard. Changes remain with regression coverage in `tests/app-storage-integration.test.js`.
  - **Verification:** See the BUG-001 resolution pass below. All three interleavings retain the committed snapshot, preserve the original elapsed absence/frozen subject, apply upcoming rename/removal/rescheduling, and recover correct history/totals through a fresh storage session after midnight.
  - **Related / remaining:** BUG-002 and BUG-005 regressions pass. BUG-008's separate unsubmitted-form loss is unchanged and remains next in scope. No unrelated findings closed; physical Android lifecycle/SAF behavior remains unverified.

## [x] BUG-002 — Copying today's schedule duplicates already elapsed classes

- **Classification:** ATTENDANCE_RELIABILITY
- **Severity:** HIGH
- **Status:** RESOLVED
- **Confidence:** Confirmed
- **Attempts:** 1
- **Location:** `src/scripts/timetable/model.js:101`; `src/scripts/attendance/model.js:184,208`.
- **Issue:** Copy-day creates fresh class IDs. Reconciliation preserves elapsed originals, then appends the replacement IDs as additional elapsed occurrences, even for identical subject/time slots. Repeated copying can inflate attendance percentages and safe leave margins.
- **Reproduction:** P01 marks Wednesday's 09:00 class absent, copies an identical Thursday slot onto Wednesday after it elapsed, and saves. Expected one occurrence remains; actual history has two, changing subject attendance from 0% to 50% without attending anything.
- **Suggested fix:** Define timetable changes' effective time and prevent replacement slots from retroactively becoming additional elapsed occurrences. Preserve the original absence and test repeated same-day copies.

- **Attempt 1 — 2026-12-12:** Confirmed the root cause before production edits using failing permanent regressions. `captureAttendanceHistory` now keeps already captured elapsed occurrences frozen for today as well as past dates; only previously pending snapshots mature into history. Reconciliation still replaces future snapshots, so revised slots take effect prospectively without ID/subject/time deduplication or storage-schema changes. Changes remain in `src/scripts/attendance/model.js`, `tests/attendance-history.test.js` and `tests/semester-storage.test.js`.
  - **Verification:** See the BUG-002 resolution pass below. Three regressions detect the original defect; repeated copies at/start/after class time preserve absence, totals, percentage and safe leave, while applicable afternoon and next-week replacements still count. Portable storage restart is tested without relying on controller handoff.
  - **Related / remaining:** Existing removal/reschedule/clear, tracking, transaction recovery and rendering regressions pass. BUG-005's separate display/subject mismatch remains for the next requested fix; no other finding is closed. Already corrupted historical duplicates are preserved rather than silently discarded. Physical Android/SAF verification remains unavailable.

## [x] BUG-003 — Imported historical icons reach HTML without validation or escaping

- **Classification:** SECURITY
- **Severity:** HIGH
- **Status:** RESOLVED
- **Confidence:** Confirmed (inert regression tests establish invalid icon acceptance and unescaped attribute output; executable impact not tested)
- **Attempts:** 1
- **Location:** `src/scripts/attendance/model.js:96`; `src/scripts/attendance/management-render.js:40`; `src/scripts/timetable/render.js:9`.
- **Issue:** Historical `subject.icon` is accepted as any string, unlike current timetable icons. Portable import calls that validator, and management rendering passes the value into `icon()`, which interpolates it directly into a quoted HTML attribute before assignment to `innerHTML`. A crafted imported dataset could introduce active markup into the app's trusted WebView; access to app data/native capabilities is a potential consequence, not a verified exploit result. Requires opening/restoring attacker-supplied data with consistent checksums.
- **Reproduction:** Static source-to-sink trace above; no executable payload or exploit reproduction was attempted. Native execution and any additional WebView mitigations remain unverified.
- **Suggested fix:** Validate historical icons against the supported icon set and escape attribute values in the shared renderer. Add inert rendering/validation tests that ensure imported fields cannot create attributes or elements.
- **Related:** BUG-006 covers a separate historical-model type-validation failure.

- **Attempt 1 — 2026-12-12:** Started at `bbdd035`, clean, with BUG-001/BUG-002/BUG-005/BUG-008 resolved. Before production edits, safe permanent regressions confirmed that unsupported icons passed historical/portable validation and metacharacters reached shared/management/today icon attributes unescaped. `validateAttendance` now uses the existing `ICONS` allowlist for both `history` and `historyPending`; shared `icon()` applies existing `escapeHtml` to its name and class attributes. Only those validation/rendering expressions changed in production; changes remain with regression tests in `tests/attendance-history.test.js`, `tests/portable-storage.test.js` and `tests/render-regressions.test.js`.
  - **Verification:** See the BUG-003 resolution pass below. All six supported icons and retired historical subjects remain valid, reopen without writes and round-trip as identical portable JSON. Checksummed unsupported icons are rejected by parsing and restore selection without modifying source bytes or active data. Exact output assertions cover quotes, apostrophes, ampersands and angle brackets in both shared attributes and historical management/today rendering, including calls without prior validation. All inputs were inert; no scripts, event handlers, executable markup or exploit execution were used.
  - **Related / remaining:** BUG-001/BUG-002/BUG-005/BUG-008 regressions pass. BUG-006's separate historical time/type validation is unchanged and remains OPEN; no other finding is resolved. Unsupported icon data is rejected rather than silently sanitized, migrated or reset. Physical Android/WebView/SAF and executable security impact remain unverified.

## [x] BUG-004 — Supported file counts can produce a journal that native recovery cannot read

- **Classification:** ATTENDANCE_RELIABILITY
- **Severity:** HIGH
- **Status:** RESOLVED
- **Confidence:** Confirmed (production JS, native guard source and Java ZIP regression; actual Android SAF execution unavailable)
- **Attempts:** 1
- **Location:** `src/scripts/storage/file-storage.js:18,90`; `src/scripts/storage/android-storage.js:5`; `android/app/src/main/java/com/bunkish/app/BackupArchive.java:27`; `android/app/src/main/java/com/bunkish/app/DatasetStoragePlugin.java:135,143,158`; `android/app/src/main/java/com/bunkish/app/RestoreStoragePlugin.java:135,146`.
- **Issue:** Portable limits count files, while native reads count files plus directories. Staging before/after copies during a large restore exceeds the native 16,384-entry limit before active application; recovery starts with the same bounded read and also fails. The folder remains journal-blocked until manual intervention. Folder restore also has a smaller 4,096-total-entry budget than the portable format permits.
- **Reproduction:** P10 creates two valid 4,096-file datasets with different semester IDs. Production commit stages a tree with 24,576 entries; the modeled native guard rejects both commit and subsequent recovery. Original active files survive, but the app cannot recover/read the folder. This requires a very large dataset (4,093 minimal semesters in the probe).
- **Suggested fix:** Align file/directory/journal budgets and preflight worst-case transaction capacity before writing a journal. Verify maximum-size folder imports and interrupted restores through native SAF.

- **Attempt 1 — 2026-12-12:** Started at `7ef2af8`, clean, after verified BUG-009. Confirmed the mismatch across portable file limits, JavaScript staging, native dataset/recovery enumeration and folder/ZIP imports. Added permanent JavaScript and Java regressions before production edits; an additional empty-directory regression failed before its correction. `file-storage.js` now preflights the union of before/after active trees, staged originals/replacements and preparation/terminal markers, checking per-file bytes, total bytes and files **plus directories before the first journal write or blocked-state change**. It reserves the longer rollback outcome and both versions' larger byte length. Native enumeration now returns its entry count through the existing Android adapter so pre-existing empty directories also consume capacity. Oversized transactions preserve every byte and allow a smaller retry without recovery. Native dataset reads reserve four portable trees plus journal overhead; folder/ZIP imports count files separately from directories. Existing 4,096-file, 8 MiB/file, 32 MiB/dataset limits, schemas and journal/recovery protocol remain unchanged. Changes remain with `tests/storage-capacity.test.js`, `BackupArchiveTest.java` and a native SAF instrumentation regression.
  - **Verification:** See the BUG-004 resolution pass below. Maximum disjoint datasets commit and recover at each transaction batch boundary, through mixed active trees and repeated recovery using only copied shared files. The simulation derives budgets from the actual native guard expressions rather than independently assuming larger limits.
  - **Related / remaining:** All previously resolved regressions pass; no other finding is closed or changed. Native SAF instrumentation is compiled but unexecuted; actual provider traversal, durability, process death and APK assembly remain unverified for the host reasons below. No new backend, dependency, authoritative storage or recovery mechanism; README unchanged.

## [x] BUG-005 — Today's class can display one subject while marking attendance for another

- **Classification:** ATTENDANCE_RELIABILITY
- **Severity:** MEDIUM
- **Status:** RESOLVED
- **Confidence:** Confirmed
- **Attempts:** 1
- **Location:** `src/scripts/attendance/model.js:193,239,350`; `src/scripts/attendance/controller.js:129`.
- **Issue:** After an elapsed class is reassigned to a different subject, statistics use its frozen historical subject, while today's card/popup use the revised timetable subject under the same class ID. Marking the displayed subject absent changes the original subject's attendance instead.
- **Reproduction:** P07 reassigns an elapsed class from Original to Physics. Today's card says Physics; marking it absent gives Original one absence while Physics still has zero total classes.
- **Suggested fix:** Resolve displayed and editable elapsed occurrences from the same frozen occurrence used for statistics, with revised weekly details applied to future occurrences.
- **Related:** BUG-002 is a distinct reconciliation problem involving replacement IDs rather than mismatched display identity.

- **Attempt 1 — 2026-12-12:** Started at `e0ebe6e` after verified BUG-002, with a clean working tree. Confirmed the root cause and three failing permanent regressions before production edits: cards/popups and overview selected revised timetable identities while statistics used frozen history. `getTodaySchedule` now combines frozen elapsed occurrences with revised upcoming entries, preferring historical subject/name/icon/time by class ID and excluding retroactive replacements. `selectOverviewTarget` uses that same occurrence selection; `renderAttendance` supplies attendance through a backward-compatible optional argument. Changes remain in `src/scripts/attendance/model.js`, `src/scripts/attendance/render.js`, `tests/attendance-history.test.js` and `tests/attendance-controller.test.js`.
  - **Verification:** See the BUG-005 resolution pass below. Model cases cover subject reassignment, rename/icon changes, subject removal, rescheduling, day removal, future details, copied replacement IDs and next-week IDs. The controller/storage test verifies the rendered card label, current overview, popup subject/time and all four marking statuses against the original subject's statistics; portable restart preserves the displayed/editable subject and absence attribution.
  - **Related / remaining:** BUG-002's regression tests remain passing; elapsed replacement IDs cannot reappear as misleading editable cards. Prior rendering, timetable handoff, transaction/recovery, lifecycle and integrity regressions pass. Unselected findings retain their status/history. No native/device verification or historical data repair is claimed.

## [x] BUG-006 — Historical time arrays pass portable validation and crash rendering/calculations

- **Classification:** ATTENDANCE_RELIABILITY
- **Severity:** MEDIUM
- **Status:** RESOLVED
- **Confidence:** Confirmed
- **Attempts:** 1
- **Location:** `src/scripts/attendance/model.js:96`; `src/scripts/timetable/model.js:30`; `src/scripts/attendance/model.js:307`.
- **Issue:** Historical times are regex-tested without requiring strings. JSON arrays containing one valid time pass regex coercion and the full portable parser, but consumers call `.split()` on the original array. A consistently checksummed malformed backup/folder can therefore be accepted and then prevent attendance UI startup or calculations.
- **Reproduction:** P06 round-trips a historical `start: ['09:00']` through `createPortableFiles`/`parsePortableFiles`; `computeSemesterStats` then throws `TypeError: value.split is not a function`. The rendering path also calls string-only `timeLabel()`.
- **Suggested fix:** Strictly validate historical entry/subject shapes, string identifiers and time types/ranges before accepting portable data; reject malformed imports without replacing usable data.

- **Attempt 1 — 2026-12-12:** Started at `a52b3a2`, clean. Confirmed regex coercion accepted historical time arrays before string-only statistics/rendering consumers; a synthetic pre-fix probe reproduced `TypeError: value.split is not a function` in both consumers. Permanent regressions failed before production edits. `validateAttendance` now checks snapshot/entry/subject object shapes, nonempty string IDs, exact five-character string times, finite time ranges and end-after-start ordering, reusing `minutes`; BUG-003's icon allowlist is retained. Changes remain in `src/scripts/attendance/model.js` with tests in `tests/attendance-history.test.js` and `tests/portable-storage.test.js`.
  - **Verification:** See the BUG-006 resolution pass below. Both history collections reject malformed start/end values and shapes without mutating input; checksummed time-array imports cannot reach restore replacement. Valid retired subjects, all supported icons, ordinary/legacy datasets and midnight/end-of-day string times remain compatible; boundary histories round-trip byte-for-byte, render, finish pending capture and calculate correctly.
  - **Related / remaining:** All previously resolved regressions, including BUG-003, pass. BUG-009's separate date iteration issue remains next in scope; no other finding is closed. Malformed data is rejected, not silently repaired/reset. No physical Android/WebView/SAF verification.

## [x] BUG-007 — Integrity failure hides the export controls for retained unsaved changes

- **Classification:** ATTENDANCE_RELIABILITY
- **Severity:** MEDIUM
- **Status:** RESOLVED
- **Confidence:** Confirmed
- **Attempts:** 1
- **Location:** `src/scripts/settings/controller.js:15,50`; `src/scripts/app.js:87,214`.
- **Issue:** Integrity handling retains dirty changes in memory, but blocked-connection Settings returns before rendering recovery entries and their export buttons. The user cannot export those retained edits until a folder can be successfully opened, and is not shown the warning that closing the app loses them. Confirmed-but-unavailable connections already have a storage recovery-backup API.
- **Reproduction:** P03 creates a dirty draft, changes the synthetic persisted timetable to cause an integrity failure, then opens Settings: one retained recovery exists, but zero `save-recovery` controls are offered.
- **Suggested fix:** Show retained changes and their lifetime warning even in blocked Settings; expose export whenever its connection prerequisites are met, with explicit errors otherwise.

- **Attempt 1 — 2026-12-12:** Started at `a6c682d`, clean. Confirmed blocked Settings returned before recovery controls and operation messages. Extracted the existing recovery markup into `renderRecovery()` and used it in both branches, also showing export results/errors in blocked Settings. No storage protocol, schemas or connection guards changed.
  - **Verification:** `node --test --test-isolation=none --test-name-pattern='blocked Settings exports|uncertain native activation' tests/app-storage-integration.test.js` — **2 failed before production edits; 2 passed after**. Cancelled/unverified exports retain identical edits; verified export parses with identical semester data, removes only the exported entry and leaves both folders unchanged. Uncertain connections show the lifetime warning but reject export explicitly without native backup calls or dropping changes.
  - **Full checks:** `npm test` — **25 file-level passes**; `node --test --test-isolation=none` — **278 passed, 0 failed**; `npm run build -- --outDir /tmp/bunkish-bug007-build` and `git diff --check` passed. Production/test diff reviewed; all previously resolved regressions remain passing. BUG-010/BUG-011 remain pending.
  - **Limitations:** Production app/controllers/storage through DOM and Android bridge doubles; no physical Android/WebView/SAF or rendered layout verification. Existing dataset compatibility and Android storage architecture retained; no README changes or push.

## [x] BUG-008 — A healthy foreground check discards unfinished timetable form input

- **Classification:** OTHER
- **Severity:** MEDIUM
- **Status:** RESOLVED
- **Confidence:** Confirmed
- **Attempts:** 1
- **Location:** `src/scripts/app.js:262`; `src/scripts/timetable/controller.js:110,345`.
- **Issue:** Returning to the app invokes `pause()`, which closes the subject/class dialog. Its unsubmitted field values exist only in the form and are not part of draft autosave. Reopening rebuilds the form from model state, losing edits even when validation succeeds and storage is unchanged.
- **Reproduction:** P08 types a new subject name without submitting, triggers a healthy foreground check, and reopens the editor. The dialog was closed and the original name replaces the typed value.
- **Suggested fix:** Preserve form state and restore the dialog after successful validation, or retain its input separately before pausing.

- **Attempt 1 — 2026-12-12:** Started at `1375e53` after verified BUG-001, clean. Confirmed that pause closed the dialog without restoring it, and subsequent explicit reopening rebuilt the form from old model values. Before production edits, five permanent integration cases reproduced the interruption for edited/new subjects, edited/new classes and copy-day selections. `src/scripts/timetable/controller.js` now remembers whether pause closed a dialog and restores that same DOM on resume, preserving unsubmitted values without submitting/autosaving them. A destroyed controller cannot resume. Changes remain with regressions in `tests/app-storage-integration.test.js`.
  - **Verification:** See the BUG-008 resolution pass below. Two background/foreground cycles retain the same form and typed/select/checkbox values, ignore submissions during validation, leave storage unchanged and allow subsequent explicit submission. Integrity failure, navigation away and destruction leave the dialog closed; submitted forms do not reopen on later resume.
  - **Related / remaining:** BUG-001's save/foreground interleavings and BUG-002/BUG-005 attendance regressions remain passing. Unselected findings remain unchanged. Unsubmitted form input stays in memory; persistence across process death, intentional dismissal or dataset/controller replacement is outside this healthy-foreground fix. Physical WebView dialog/keyboard/focus behavior remains unverified.

## [x] BUG-009 — Accepted early calendar years break tracking-date iteration

- **Classification:** ATTENDANCE_RELIABILITY
- **Severity:** MEDIUM
- **Status:** RESOLVED
- **Confidence:** Confirmed
- **Attempts:** 1
- **Location:** `src/scripts/attendance/model.js:15,40,148`.
- **Issue:** Tracking validation accepts four-digit representations of years 0100–0999, but `localDateIso()` omits year padding. Date iteration then either throws on the next parse or exits early through lexicographic comparison, omitting actual classes. Requires an unusually early tracking date, for example in edited/imported data.
- **Reproduction:** P09 accepts `0999-01-01` but generates `999-01-02`, stopping capture after the first date and counting zero current classes. Accepted `0100-01-01` instead causes capture to throw `Invalid attendance date`.
- **Suggested fix:** Keep ISO years consistently padded and validate supported tracking ranges before persistence/import. Verify capture and statistics agree for every accepted date format.

- **Attempt 1 — 2026-12-12:** Started at `0eea540` after verified BUG-006, clean. Confirmed that accepted early years lost their padding in `localDateIso`, invalidating date iteration/lexicographic comparisons. Before production edits, permanent regressions reproduced failed round trips, truncated early-year capture and overflow past the last supported date. `localDateIso` now pads years to four digits; parsing requires canonical string dates, arithmetic validates its result against the unchanged supported range (0100–9999), and tracked-date iteration stops at its inclusive end instead of stepping into an unsupported year. Changes remain in `src/scripts/attendance/model.js`, `tests/attendance-history.test.js` and `tests/portable-storage.test.js`.
  - **Verification:** See the BUG-009 resolution pass below. January date formatting/day increments round-trip in every supported year, with leap-century and year-rollover checks. Capture and uncaptured/captured statistics agree against independently enumerated local calendars at the lower bound, 0999→1000, a modern control and the upper bound; absence editing, rendering and repeated capture remain correct. Early-year portable/legacy datasets retain dates/history and serialize unchanged without migration.
  - **Related / remaining:** All previously resolved regressions remain passing, including BUG-003 and BUG-006 validation/import tests. No other finding is closed. Existing JSON schema and supported year range remain unchanged; malformed date representations are rejected, not coerced or repaired. Physical Android/WebView/SAF behavior remains unverified.

## [x] BUG-010 — Android Back stays intercepted after attendance saving finishes

- **Classification:** OTHER
- **Severity:** LOW
- **Status:** RESOLVED
- **Confidence:** Confirmed (native enabled-state requests observed through the bridge double)
- **Attempts:** 1
- **Location:** `src/scripts/attendance/controller.js:48,58`; `src/scripts/back-navigation.js:25`.
- **Issue:** Root-screen rendering enables native interception while a history save is pending. Successful queue completion decrements the busy counter without notifying back navigation. The next Back is swallowed while JS finally disables interception; normal exit requires another press.
- **Reproduction:** P04 completes an automatic root attendance save: `isBusy()` is false but the last native enabled request is true. Pressing Back changes it to false without exiting.
- **Suggested fix:** Synchronize back state whenever pending-save or manual-saving state settles, including success paths without another render.

- **Attempt 1 — 2026-12-12:** Started at `30f7bed`, clean. Confirmed successful automatic and manual saves left the native Back enabled request stale. `persist()` now notifies after successful pending-counter settlement; manual marking also notifies after clearing `state.saving`. Rejected automatic saves use the existing dirty-state/error render notification, avoiding an intermediate release before unsaved changes are flagged. Destroyed controllers do not send settlement notifications. No native or storage changes.
  - **Verification:** `node --test --test-isolation=none --test-name-pattern='native Back' tests/attendance-controller.test.js` — before production edits, **2 failed, 1 passed**. `node --test --test-isolation=none tests/attendance-controller.test.js tests/back-navigation.test.js` — **20 passed, 0 failed** afterward. Permanent regressions observe native enabled requests for two queued automatic saves, manual popup completion and failed-save retry; interception remains enabled while queued/dirty and clears without another Back press when settled.
  - **Full checks:** `npm test` — **25 file-level passes**. Initial `node --test --test-isolation=none` — **279 passed, 2 failures** (BUG-001 rename polling timeout plus parent), while running alongside `npm test`. Focused BUG-001 rerun (`node --test --test-isolation=none --test-name-pattern='foreground validation retains timetable commits' tests/app-storage-integration.test.js`) — **4 passed**; standalone full rerun — **281 passed, 0 failed**. `npm run build -- --outDir /tmp/bunkish-bug010-build` and `git diff --check` passed; final diff reviewed. No changes to the prior regression or its polling helper.
  - **Limitations:** Controller and Back coordinator execute with a native plugin double; actual Android Back gestures/exit and WebView lifecycle remain unverified. One transient polling timeout remains a test reliability limitation; its cause is not established. All prior fixes pass the final full run; BUG-011 remains pending. Dataset format and compatibility unchanged; no push.

## [x] BUG-011 — Attendance navigation label contains a spelling error

- **Classification:** OTHER
- **Severity:** LOW
- **Status:** RESOLVED
- **Confidence:** Confirmed (static markup)
- **Attempts:** 1
- **Location:** `src/components/navigation.html:9`.
- **Issue:** The primary tab displays and exposes the accessible text “Attendancee Preview.”
- **Reproduction:** Read the navigation fragment or load any app screen; the extra `e` is literal shared markup.
- **Suggested fix:** Change the label to “Attendance Preview.”

- **Attempt 1 — 2026-12-12:** Started at `72607e1`, clean. Verified the literal extra `e` in `src/components/navigation.html` before editing; changed only `Attendancee` to `Attendance`, keeping the existing line break, button attributes and navigation behavior. No permanent regression added for a static copy correction.
  - **Verification:** A `node --input-type=module` probe read the production navigation fragment, parsed it using `appDom()`'s existing `root.createElement()` helper and asserted the attendance button text matches `/Attendance\s*Preview/`, contains no `Attendancee`, and still controls `attendance-view` — passed. The first probe queried the unmounted app skeleton and failed with a null button; corrected to explicitly load the fragment before querying. `npm test` — **25 file-level passes**; `node --test --test-isolation=none` — **281 passed, 0 failed**; `npm run build -- --outDir /tmp/bunkish-bug011-build` and `git diff --check` passed. Final one-line production diff reviewed; all prior bug regressions remain passing.
  - **Limitations:** Static/DOM-double label verification; no rendered 444 × 985 layout, physical Android/WebView or accessibility-service execution. Existing report-level Android/SAF/APK limitations remain. All BUG-001–BUG-011 statuses are now RESOLVED; earlier fixes and dataset compatibility checks pass without schema, dependency or architecture changes. No README changes or push.

## Resolution pass — 2026-12-12 — BUG-002

- **Revision / working tree:** Started at `2a2c5a99cfc7bd7de74e274ea3fc1e50b509f251`, clean; this fix and report are committed together. Audit report was previously ignored/untracked and is explicitly included in the fix commit.
- **Tests:**
  - `node --test --test-isolation=none --test-name-pattern='repeated same-day copies|replacement slots|copy-day saves' tests/attendance-history.test.js tests/semester-storage.test.js` — **3 failed with the original production condition restored**, confirming all new regressions detect BUG-002; fixed code restored afterward.
  - `node --test --test-isolation=none tests/attendance-history.test.js tests/semester-storage.test.js tests/file-storage.test.js tests/attendance-controller.test.js tests/render-regressions.test.js` — **79 passed, 0 failed**.
  - `npm test` — **24 file-level passes**; `node --test --test-isolation=none` — **225 passed, 0 failed**, rerun after restoring fixed production code. Includes prior transaction/recovery, integrity, lifecycle and independently numbered rendering-bug regressions.
  - `npm run build -- --outDir /tmp/bunkish-bug002-build` and `git diff --check` — passed.
- **Limitations:** Deterministic synthetic model, controller and storage tests; no physical device/emulator or native SAF execution. Historical audit probes remain unchanged and assert defective behavior, so are not post-fix acceptance tests. Unselected findings retain their status/history.

## Resolution pass — 2026-12-12 — BUG-005

- **Revision / working tree:** Started at `e0ebe6e`, clean; this fix and report are committed together, after BUG-002.
- **Tests:**
  - `node --test --test-isolation=none --test-name-pattern='frozen elapsed identities|retroactive replacement IDs|historical subject after reassignment' tests/attendance-history.test.js tests/attendance-controller.test.js` — **3 failed before production edits**, demonstrating revised subject/time selection and incorrect replacement IDs.
  - `node --test --test-isolation=none tests/attendance-history.test.js tests/attendance-model.test.js tests/attendance-controller.test.js tests/semester-storage.test.js tests/file-storage.test.js tests/render-regressions.test.js` — **88 passed, 0 failed**, including BUG-002 regressions and the three new BUG-005 regressions.
  - `npm test` — **24 file-level passes**; `node --test --test-isolation=none` — **228 passed, 0 failed**.
  - `npm run build -- --outDir /tmp/bunkish-bug005-build` and `git diff --check` — passed.
- **Limitations:** Synthetic DOM/controller and portable storage tests establish identity, marking, restart and regression behavior. Physical Android/WebView layout and native SAF execution were not run; no production native code, dependencies, schemas or storage backends changed. Original audit probes remain historical assertions of defective behavior, not acceptance tests.

## Resolution pass — 2026-12-12 — BUG-001

- **Revision / working tree:** Started at `d4cb6f0`, clean; code, regressions and report committed together using the current AGENTS.md Conventional Commits convention.
- **Tests:**
  - `node --test --test-isolation=none --test-name-pattern='foreground validation retains timetable commits' tests/app-storage-integration.test.js` — before production edits, **3 failing cases** (rename, removal, reschedule; runner reports 4 failures including the parent).
  - `node --test --test-isolation=none tests/app-storage-integration.test.js tests/attendance-controller.test.js tests/attendance-history.test.js tests/timetable-controller.test.js tests/render-regressions.test.js` — **76 passed, 0 failed**.
  - `npm test` — **24 file-level passes**; `node --test --test-isolation=none` — **232 passed, 0 failed**, including BUG-002 and BUG-005 regressions, integrity failures and existing transaction/recovery checks.
  - `npm run build -- --outDir /tmp/bunkish-bug001-build` and `git diff --check` — passed.
- **Limitations:** Deterministic clock and held-write interleavings execute production app/controllers/storage through DOM/Android bridge doubles. No physical Android/WebView/SAF execution; native code and storage architecture unchanged. Historical audit probes still assert old defects and are not acceptance tests.

## Resolution pass — 2026-12-12 — BUG-008

- **Revision / working tree:** Started at `1375e53`, clean; code, regressions and report committed together, after BUG-001.
- **Tests:**
  - `node --test --test-isolation=none --test-name-pattern='unfinished timetable dialogs|paused timetable dialogs' tests/app-storage-integration.test.js` — before production edits, **5 failing form cases** (runner reports 6 failures including their parent), while the 3 defensive cases and their parent passed; afterward **10 passed, 0 failed**.
  - `node --test --test-isolation=none tests/app-storage-integration.test.js tests/timetable-controller.test.js tests/attendance-controller.test.js tests/attendance-history.test.js tests/back-navigation.test.js tests/render-regressions.test.js` — **92 passed, 0 failed**.
  - `npm test` — **24 file-level passes**; `node --test --test-isolation=none` — **242 passed, 0 failed**, including BUG-001, BUG-002 and BUG-005 regression coverage.
  - `npm run build -- --outDir /tmp/bunkish-bug008-build` and `git diff --check` — passed; final production/test diff reviewed.
- **Limitations:** Production app/controller/storage paths tested with DOM and Android bridge doubles; no physical Android/WebView/SAF, keyboard or rendered-layout testing. No native, dependency, schema or backend changes; no push.

## Resolution pass — 2026-12-12 — BUG-003

- **Revision / working tree:** Started at `bbdd035`, clean; application changes, permanent regressions and report committed together following AGENTS.md. No dependencies, schemas, native code or storage architecture changed; no push.
- **Tests:**
  - `node --test --test-isolation=none --test-name-pattern='historical validation preserves|rejects unsupported historical icons|shared icon rendering|historical icons stay escaped|portable history preserves|checksummed unsupported historical icons' tests/attendance-history.test.js tests/render-regressions.test.js tests/portable-storage.test.js` — before production edits, **6 failing cases** plus their portable-test parent (**7 failures** reported); the two compatibility tests passed.
  - `node --test --test-isolation=none tests/attendance-history.test.js tests/attendance-model.test.js tests/render-regressions.test.js tests/portable-storage.test.js tests/restore.test.js` — **47 passed, 0 failed**.
  - `npm test` — **24 file-level passes**; `node --test --test-isolation=none` — **251 passed, 0 failed**, including all previously resolved bug regressions, legacy folder compatibility, integrity and transaction/recovery coverage.
  - `npm run build -- --outDir /tmp/bunkish-bug003-build` and `git diff --check` — passed; final production/test diff reviewed.
- **Limitations:** Inert model/portable/restore tests and serialized HTML assertions establish the validation and escaping fix. No executable security payloads, real user data, physical Android/WebView rendering, native SAF/provider testing or comprehensive security audit. Valid supported datasets retain their schema and bytes; malformed unsupported-icon data is not repaired automatically.

## Resolution pass — 2026-12-12 — BUG-006

- **Revision / working tree:** Started at `a52b3a2`, clean; code, regressions and report committed together. Existing schema and storage architecture retained.
- **Tests:**
  - `node --test --test-isolation=none --test-name-pattern='non-string historical|malformed snapshot shapes|checksummed historical time arrays|valid historical boundary times' tests/attendance-history.test.js tests/portable-storage.test.js` — before production edits, **10 failing cases plus their portable-test parent (11 failures reported)**; boundary compatibility case passed. Pre-fix synthetic `node --input-type=module` probe also confirmed array acceptance followed by calculation and rendering `TypeError`s.
  - `node --test --test-isolation=none tests/attendance-history.test.js tests/attendance-model.test.js tests/portable-storage.test.js tests/restore.test.js tests/render-regressions.test.js` — **59 passed, 0 failed**.
  - `npm test` — **24 file-level passes**; `node --test --test-isolation=none` — **263 passed, 0 failed**, including every previously resolved regression and valid portable/legacy compatibility coverage.
  - `npm run build -- --outDir /tmp/bunkish-bug006-build` and `git diff --check` — passed; production/test diff reviewed.
- **Limitations:** Synthetic JSON/model/restore and serialized rendering tests; no real user data, physical Android/WebView, native SAF/provider or APK testing. Shared timetable helpers and unrelated validation behavior were not changed.

## Resolution pass — 2026-12-12 — BUG-009

- **Revision / working tree:** Started at `0eea540`, clean; code, regressions and report committed together after BUG-006.
- **Tests:**
  - `node --test --test-isolation=none --test-name-pattern='accepted calendar years|existing supported range|tracking .* captures every date|early-year datasets' tests/attendance-history.test.js tests/portable-storage.test.js` — before production edits, **7 failing cases plus their portable-test parent (8 failures reported)**; modern-date control passed.
  - `node --test --test-isolation=none tests/attendance-history.test.js tests/attendance-model.test.js tests/portable-storage.test.js tests/semester-storage.test.js tests/settings-controller.test.js tests/render-regressions.test.js` — **86 passed, 0 failed**.
  - The focused command above with `TZ=Asia/Kolkata` and separately `TZ=America/New_York` — **9 passed, 0 failed in each timezone**; includes January round trips for all 9,900 supported years plus leap/century/year-boundary cases and portable/legacy reopen checks.
  - `npm test` — **24 file-level passes**; `node --test --test-isolation=none` — **272 passed, 0 failed**, including all previously resolved regressions.
  - `npm run build -- --outDir /tmp/bunkish-bug009-build` and `git diff --check` — passed; final production/test diff reviewed.
- **Limitations:** Synthetic clocks, bounded multi-day capture windows and portable storage doubles; no millennia-long catch-up stress test, exhaustive timezone/calendar coverage, physical Android/WebView/SAF or native APK testing. Existing portable size limits are unchanged. No unrelated functionality, dependencies, schemas or storage backends changed; no push.

## Resolution pass — 2026-12-12 — BUG-004

- **Revision / working tree:** Started at `7ef2af8`, clean; code, permanent regressions and this report committed together under AGENTS.md conventions. No push or unrelated functionality changes.
- **Capacity derivation:** A supported tree has at most 4,096 files and fewer than 4,096 directories (one semester directory per required subject-settings file, plus `semesters`). Import enumeration permits 8,192 total entries, including an optional wrapper, while retaining the separate 4,096-file ceiling. Dataset/recovery enumeration permits **32,776 entries** (`4096 * 8 + 8`) and **159,383,552 bytes / 152 MiB** (`4 * 32 MiB + 3 * 8 MiB`): the union of both active versions and both staged copies, their directories, transaction parents and three bounded metadata documents. JavaScript checks actual projected paths/bytes against these bounds before mutation, including native-reported extra directory entries. Valid portable datasets remain within these bounds; oversized corrupt originals or directory-heavy trees are rejected without creating a journal. This is a protocol capacity bound, not a guarantee of physical free space or device memory.
- **Tests and evidence:**
  - Before production edits, `node --test --test-isolation=none tests/storage-capacity.test.js` — **3 failed, 1 passed** (the initial simulation used the proposed budget); the new Java maximum-tree ZIP regression also failed with `The backup contains too many entries` (**13 passed, 1 failed** overall). Before the native entry-count correction, `node --test --test-isolation=none --test-name-pattern='native directory counts' tests/storage-capacity.test.js` — **1 failed**, observing an attempted journal write.
  - Final regressions against an isolated copy of all production JS and native Java sources from `7ef2af8`, with the existing node_modules linked: `node --test --test-isolation=none /tmp/bunkish-bug004-baseline/tests/storage-capacity.test.js` — **5 failed, 0 passed**. The refined simulation reads native guard expressions directly: a valid maximum-size restore overflows the original native budget during staging; original code also fails all preflight/no-mutation checks. Working production files were not reverted for this check.
  - `npm test` — **25 file-level passes**; `node --test --test-isolation=none` — **277 passed, 0 failed**. Includes all previous fixes and existing per-write/torn-write, rollback, corrupt-original, restore, integrity and lifecycle regressions. New capacity cases cover two valid disjoint 4,096-file datasets, all six transaction batches, a mixed active tree, folder-only transfer/repeated recovery, rejection before any mutation for entry/byte/per-file excess, a smaller retry, and native directory-count propagation through the Android adapter.
  - `python3 /tmp/bunkish-bug004-java-check.py` — **14 Java tests passed**. This invokes `javac` on `BackupArchive.java`, `StorageLocation.java` and their two JUnit test classes into `/tmp/bunkish-bug004-java`, then `java ... org.junit.runner.JUnitCore com.bunkish.app.BackupArchiveTest com.bunkish.app.StorageLocationTest`, using cached JUnit 4.13.2/Hamcrest 1.3. Maximum-file ZIPs with explicit directories at root and inside a wrapper now read successfully; excess files, directory-only entry overflow and existing byte/depth/CRC/path/UTF-8 bounds remain rejected.
  - `python3 /tmp/bunkish-bug004-native-compile.py` — **all 10 production/instrumentation Java sources compiled** with `javac -proc:none`, Android SDK 36, and cached Capacitor/AndroidX/JUnit artifacts into `/tmp/bunkish-bug004-native-classes`. The added SAF regression exercises the production folder reader at 4,096 files, rejects a 4,097th file, and reads a staged disjoint journal above the old 16,384-entry ceiling. **Compilation only; this test did not execute on Android.**
  - `npm run build -- --outDir /tmp/bunkish-bug004-build` and `git diff --check` — passed; final production/test/report diff reviewed. Build output remained outside the repository.
- **Actual native Android SAF / APK limitations:** `./gradlew --offline --no-daemon :app:testDebugUnitTest :app:assembleDebug :app:compileDebugAndroidTestJavaWithJavac` initially failed on the sandbox's read-only Gradle lock; after escalation it failed before any task with `Could not determine a usable wildcard IP for this machine`. `adb devices -l` failed to bind its listener (`Operation not permitted`), including after escalation. Consequently no physical device/emulator SAF execution, Android instrumentation run or complete APK build was possible. The successful Java ZIP tests execute production pure Java; the JavaScript storage/bridge tests **simulate** native enumeration budgets and are not SAF verification. Empty directory counters and native guard arithmetic were source-reviewed and compiled, not provider-tested. Physical storage exhaustion, external changes after preflight, power loss, OEM/provider behavior and device memory pressure remain untested; existing SAF non-atomicity limitations still apply. Historical audit probes remain unchanged assertions of old defects, not post-fix acceptance tests.
