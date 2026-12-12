# L.I.F.E. – Localized Intelligent First-aid Evaluator

An offline CPR practice aid. A webcam and in-browser pose estimation (MediaPipe Tasks Vision) check two things during chest compressions: whether the elbows are **locked** and whether the **rate** is within 100–120 compressions per minute. Results are stored on the same computer in SQLite.

Built with React + TypeScript (Vite) for the dashboard and Node.js + Express + better-sqlite3 for the local server. No internet connection is needed after installation, and camera video never leaves the browser.

> **Training aid only. Not a medical device.** It evaluates adult CPR practice for elbow lock and cadence only. A single 2D webcam cannot measure compression depth, recoil, hand placement or rescue breaths. The 80 % pass mark is a placeholder to be confirmed with a qualified first-aid trainer.

## Requirements

- Node.js **20 or newer** (LTS recommended)
- Chrome or Edge (current version); Firefox works but runs pose detection more slowly
- A webcam (720p at 30 fps recommended)
- Windows 10/11 (also runs on macOS and Linux)

## Starting L.I.F.E.

**Windows:** double-click the **L.I.F.E.** shortcut on the Desktop (or `run_life.bat`). To create the shortcut on another computer, run `npm run shortcut` once in this folder.

**Any platform:** in this folder run `npm start` (or `node start_life.js`).

The launcher installs dependencies on the first run, rebuilds the dashboard only when its source has changed, starts the server, and opens http://localhost:3001 in your browser. Keep the window open while using the app; press Ctrl+C to stop.

Options: `--no-browser` to skip opening the browser, `--rebuild` to force a dashboard build. Set `PORT` to use a port other than 3001.

### Sign-in background

The sign-in screen shows an animated CPR scene (a pose-tracked rescuer compressing at 110 BPM with an ECG trace and a 30:2 counter). To use your own video instead, put `login-bg.mp4` (or `.webm`) in `dashboard/src/assets/`; it is bundled at the next start, so it still works offline. The **Pause background** button stops the motion, and the animation is replaced by a still frame when the computer's "reduce motion" setting is on.

### First sign-in

On a new database the server creates one account: username **`admin`**, initial password **`admin123`**. You must choose a new password (at least 8 characters) immediately after signing in. Create trainer accounts under **Settings → User accounts**; each new user also replaces their temporary password at first sign-in.

Five wrong passwords lock sign-in for that username for 5 minutes.

### Network access

The server only accepts connections from this computer (`127.0.0.1`). To let another device on the network open the dashboard (for example a second screen showing the live monitor), start it with `HOST=0.0.0.0`. Only do this on a trusted network.

## Using it

1. **Trainees:** add each trainee and tick the consent box. Sessions cannot be saved until consent is recorded. When an **admin** adds a trainee, a sign-in account is created by default: the username (e.g. `juan.delacruz`) and a temporary password are shown **once** (copy or print a slip for the trainee). Trainees choose their own password at first sign-in and then see **My Progress** (their sessions, average accuracy, accuracy trend and procedure results), **Practice** (the Live Session for themselves only, with the same camera feedback and step-by-step guide) and the CPR Guide. Trainees never see other trainees' results.
   - **Every practice session is recorded and shown to both sides.** While a trainee practises, the admin's Dashboard shows it live in the *Live session monitor*; once saved, it appears in the trainee's My Progress, in the staff Dashboard (Recent sessions) and History with a **Self-practice** badge. Self-practice needs recorded consent like any session.
   - **Dashboard scope.** By default all Dashboard figures (sessions today, totals, averages, pass rate, 30-day trend) count **all sessions**. A switch narrows them to **Supervised** (sessions run by a trainer, the Chapter 4 evaluation set) or **Self-practice**. The API takes the same `scope=all|supervised|self` parameter.
   - **Bulk import** (admin): *Import CSV* on the Trainees page takes a class list saved from Excel or Google Sheets, or rows pasted from a spreadsheet (columns `full_name`, `organization`, `consent`, `notes`; a template is offered). It previews the rows, skips duplicates and can create sign-in accounts for everyone, with printable slips and a CSV of the temporary passwords (shown once).
   - **Select all and bulk actions:** on the Trainees page, tick trainees (or *Select all*; on narrow screens a *Select all* line appears above the cards) to **assign practice** to all of them at once (trainers and admins), or, as admin, create their sign-in accounts or reset their passwords (one sheet of printable slips and a CSV sign-in list), move them to a section, deactivate or reactivate them. Announcements have *Select all* and *Delete selected*; forwarding a message has *Select all* (up to 20 people).
   - **Motivation on My Progress:** a weekly practice goal the trainee sets (default 3 sessions), a day streak, 14 **badges** (first pass, 5/10/25 sessions, 3- and 7-day streaks, 90% accuracy, rate on target, 80% compression fraction, perfect procedure, a pass in an actual session and in test mode, weekly goal), **personal coaching tips** worked out from the last 5 sessions (each recurring mistake with a practice drill, plus strengths), a **practice vs actual** comparison, and the trainer's observation for each session. Staff see the same tips and badges in a trainee's profile.
   - **Trainees can download their own data** from My Progress: a personal backup (JSON with every compression recorded, their competency, assignments and quiz attempts), a progress report (PDF), their sessions (CSV), and a Certificate of Practice Completion for any of their sessions. For existing trainees use the key button to create a login, and the reset button for a new temporary password. Deactivating a trainee disables their sign-in.
2. **Live Session:** choose a trainee. A step-by-step panel follows the 2025 AHA adult sequence: the trainer confirms steps 1–2 (scene, response, breathing, calling 911 and an AED), then starts compressions (step 3). The trainer selects the victim (adult, child, infant) and the number of rescuers, which sets the ratio (30:2, or 15:2 for a child or infant with two rescuers); the panel counts each cycle toward about 5 cycles of 30:2 in 2 minutes and prompts for 2 breaths at the end of each cycle (step 4); "AED has arrived" walks through the AED steps and resumes CPR (step 5); the timer marks when to switch compressors (step 6). Finger tracking draws both hands and checks that they are stacked (it can be turned off on slow computers). Steps must be done in order, and the end-of-session summary shows a **Procedure followed** checklist and score (separate from the accuracy-based Pass/Needs Improvement). The camera starts so the trainee can get into position; **Start** becomes available once the arm is visible. A 3-2-1 countdown runs, then the session timer (default 2 minutes).
   - The large cue over the video says what to fix: *Push faster*, *Slow down*, *Lock your elbows* or *Good – keep going*. Optional metronome and spoken cues are available. **EN / FIL** switches the on-screen and spoken cues and prompts to Filipino (e.g. *Bilisan pa*, *Ituwid ang mga siko*); speech uses a Filipino voice when the computer has one.
   - **Test mode** hides the coaching cues, breath prompts, metronome, elbow readout and live figures (only the AED steps remain), to measure what the trainee can do without help. Results appear at the end as usual and the session is marked *Test*. Analytics compares coached with test-mode sessions.
   - **Compression fraction (CCF)**: the share of the session spent compressing (pauses over 2 s, such as breaths, are left out). AHA asks for at least 60%, ideally 80%. It is shown in the summary, History, reports and Analytics.
   - **Trainer observation:** after a session is saved (or later from Session History) the trainer records what the camera cannot measure: compression **depth**, full chest **recoil** and **hand position** (adequate / needs work / not judged) and a note. The trainee sees it on My Progress; Analytics and the session reports include it.
   - **Rescuer fatigue (quality from start to finish):** for sessions with at least 30 compressions over 45 s, the first third of the session is compared with the last third: share of correct compressions, elbows locked and average rate. A drop of 10 points or more in correct compressions, 15 points in locked elbows, or a rate drift of 10/min or more is flagged as *Signs of fatigue*. It is shown in the end-of-session summary and in Session History; the server works it out again from the saved compression records (it never trusts the browser's figure), feeds a coaching tip ("Keep your quality to the end") and adds it to Analytics.
   - Sessions where the camera failed or nobody was in view are not saved.
   - Every session is stored in the browser first and then uploaded, so nothing is lost if the server is stopped or the sign-in expires. A badge in the top bar shows anything not yet uploaded; uploads retry automatically from any page.
3. **Dashboard:** today's figures, a 30-day trend, a live monitor of the session in progress and staff announcements.
   - **Analytics** (staff) compares **self-practice** with **actual** sessions (run by a trainer or recorded by a trainee as actual) over 7 days, 30 days, 90 days, a year or all time: accuracy gap, head-to-head figures, accuracy over time, sessions recorded, score distribution, compression rate on target, training days, missed procedure steps, whether more practice goes with better actual results, and a per-trainee comparison. It also shows compression fraction, rescuer fatigue, coached vs test-mode results and trainer observations, and can be narrowed to one **organization**. **Download** gives the whole page as a PDF report or the figures as CSV. Every figure and chart is worked out from the sessions saved in the database: there is no sample or demo data, and an empty period shows an empty state instead. The API is `GET /api/stats/analytics?days=7|30|90|365|all&organization=` and `GET /api/export/analytics?format=pdf|csv`.
4. **History, Reports:** past sessions with charts; tick sessions (or *Select all* matching the filters) to **download their data with graphs** (a PDF with the rate and elbow-angle graphs and a table of every compression, or a CSV with one row per compression) or, as admin, **delete them in bulk**; **PDF reports** (sessions, trainee list, class report, per-compression data; CSV also available) and a *Certificate of Practice Completion* downloadable as a **PDF** (this confirms a practice session only; it is not CPR certification).
5. **Settings & Backup** (admin): data backups (see below), calibration values, metronome speed and user accounts.
   - **Sections** (admin; trainers see **My Sections**): split trainees into sections (classes, e.g. *BSN 2-A*) and give each section **one trainer**; a trainer can handle several sections. Once the first section exists, **each trainer sees only the trainees in his own sections**: the Trainees list, sessions and Session History, Dashboard, Analytics, live monitor, CPR Quiz results, competency, practice assignments, reports and exports, and Messages (a trainee can message only his own section's trainer and the administrators). Administrators still see everyone and can filter the Trainees page and the class report by section. Trainees without a section are seen by administrators only (the Sections page warns about them). Until the first section is created nothing changes: every trainer sees every trainee. Put trainees in sections on the Sections page (tick them, choose a section, **Move**), in the trainee's Add/Edit form, or with a `section` column (or *Put everyone in section*) in **Import CSV**. A trainer's new trainee goes into his section. Moving a section to another trainer moves its trainees with it; deleting a section keeps its trainees (without a section). **Limit: at most 30 active trainees per trainer** across all his sections (setting *Trainees per trainer (max)* in Settings & Backup → Session, 1–200). A move, a change of a section's trainer, a new trainee or a reactivation that would go over the limit is refused with a message saying how many places are left (HTTP 409, code `TRAINER_FULL`); Import CSV skips the extra rows and lists them. The Sections page shows each trainer's load (for example *28/30*). API: `GET/POST /api/sections`, `PUT/DELETE /api/sections/:id`, `POST /api/sections/assign`; `?section=<id>|none` on the trainee list (`section_id`), dashboard, analytics, competency, quiz results and exports.
   - **Announcements** (admin): messages for trainees (shown on My Progress), staff (Dashboard) or everyone, optionally pinned or with an end date.
   - **Activity log** (admin): who signed in (and failed sign-ins), added, imported or changed trainees and accounts, changed settings, deleted sessions, saved observations, downloaded backups and so on. Filter, search and download as CSV; the latest 20,000 actions are kept.
   - **Evaluation survey** (every account): the ISO/IEC 25010 questionnaire in the app (see below). Trainers and admins can change its statements on the **Edit statements** tab.
   - **Messages** (every account): private one-to-one chat. Administrators and trainers can message anyone (admin ↔ trainer, trainer ↔ trainee, admin ↔ trainee, staff ↔ staff); trainees can message trainers and administrators but not other trainees. With sections, a trainer and a trainee can message each other only when the trainee is in that trainer's section. The menu shows the number of unread messages; new messages, *Seen*, unsent and pinned messages appear **at once** through a live connection (`GET /api/messages/stream`, Server-Sent Events; if it is blocked the page checks every 3 seconds). Each message has a **⋯** menu: **Pin** (shown at the top of the conversation for both people), **Forward** (a copy, marked *Forwarded*, to up to 20 people you may message), **Remove for you** (only you stop seeing it) and, for your own messages, **Unsend for everyone** (both see *unsent a message*; its file is deleted unless a forwarded copy still uses it). The trash button in the conversation header **deletes the conversation for you** (the other person keeps it; new messages show again). **Photos and files** of any type and **any size** can be attached (paperclip button, drag and drop, or paste a picture): uploads stream straight to disk with a progress bar and *Cancel*, photos (JPEG, PNG, GIF, WebP) show in the chat, other files are downloaded, and only the two people in the conversation can open them (signed links). There is no size limit; the server only keeps a safety reserve of free disk space (`LIFE_ATTACHMENT_RESERVE_MB`, default 512) so a huge file cannot fill the disk. Files are kept in `database/attachments/` (not in the database file, so *Download backup* does not include them; copy that folder too); deleting a message deletes its file. On the Render free plan the disk is erased at every restart: with Turso cloud storage on, each attached file is also copied to Turso in the background (the chat shows *Saving an online copy* until it is done) and brought back automatically the first time it is opened after a restart, up to `LIFE_CLOUD_FILES_MB` in total (default 4096 MB; a file beyond that is marked *Not kept online*). Without Turso, files last only until the next restart (the chat then shows *no longer on the server*). See `server/lib/fileVault.js`. Messages are stored only in the L.I.F.E. database. On the laptop copy everyone signs in on that laptop (or on the training network, see *Network access*); on the online copy people can chat from their own devices. API: `GET /api/messages/contacts`, `GET /api/messages/unread`, `GET/POST /api/messages/with/:userId`, `POST /api/messages/with/:userId/file-check`, `POST /api/messages/with/:userId/file?name=&type=` (raw body), `GET /api/messages/files/:id` (signed link), `GET /api/messages/stream` (live events), `DELETE /api/messages/with/:userId` (delete conversation for you), `POST /api/messages/:id/unsend` (also `DELETE /api/messages/:id`), `POST /api/messages/:id/remove`, `POST`/`DELETE /api/messages/:id/pin`, `POST /api/messages/:id/forward` `{ to: [user_id] }`.
6. **CPR Quiz** (every account): 18 multiple-choice questions on adult basic life support (recognising cardiac arrest, calling 911, hand position, rate, depth, recoil, breaths, hands-only CPR, pauses, the AED, team CPR, children and when to stop). Questions and answers are shuffled each time; the correct answers stay on the server until the quiz is submitted, then every answer is shown with an explanation. Pass mark 80%; it can be retaken. Staff open **Trainee results**: first attempt (pre-test) vs latest (post-test) average, each trainee's first, latest and best score, and the questions ranked hardest first with the most-chosen wrong answer, to show what to go over again in class. API: `GET /api/quiz`, `POST /api/quiz/attempts`, `GET /api/quiz/results?organization=`.
   - **Edit questions** (trainer or admin, a tab on the CPR Quiz page): edit any question (topic, wording, 2 to 6 choices, which one is correct, explanation), add new ones, change the order, remove and restore. A removed question is hidden, not deleted, so earlier attempts keep their meaning; scores already given never change. Editing a question that has already been answered shows a warning. **Restore defaults** brings back the 18 original questions and keeps the ones you added. Every change is in the Activity log. API: `GET/POST /api/quiz/questions`, `PUT/DELETE /api/quiz/questions/:id`, `POST /api/quiz/questions/:id/restore|move`, `POST /api/quiz/questions/reset`.
7. **Competency and refresher** (skill retention): a trainee is **Competent** when all four are met: (1) passed an actual session in **test mode**, (2) compression fraction of at least 60% in that session, (3) the trainer's observation confirms depth, recoil and hand position for that session, and (4) a CPR Quiz score of 80% or more (not required for trainees without a sign-in). Competency lasts **`refresher_days`** (default 180 days, counted from the oldest of the four), shows *Refresher due soon* in the last 30 days and *Refresher due* after that, because CPR skills fade within months. The status and its checklist appear on My Progress, in the trainee's profile, as a column on the Trainees page and in a *Competency and refreshers* panel on the Dashboard (with a *Needs attention* list). This is a training record for the program, **not** a CPR certification.
8. **Practice assignments:** in a trainee's profile, staff assign practice (*Assign practice*, or **Assign as practice** on any coaching tip): what to practise, how many sessions, which sessions count (any, rate in range, elbows locked ≥ 80%, compression fraction ≥ 80%, CPR steps ≥ 80%, test mode), an optional minimum accuracy and due date, and a note. Progress updates by itself from the trainee's sessions saved after the assignment was made; the trainee sees it under *Practice from your trainer* on My Progress. Assignments show *In progress*, *Completed*, *Overdue* or *Cancelled* and can be cancelled, reopened or deleted. API: `GET/POST /api/assignments`, `PUT/DELETE /api/assignments/:id`.
9. **Class report** (Reports & Export, staff): one row per active trainee of a class or organization (or all): sessions (actual / practice), best and latest accuracy, last session, average compression fraction, best quiz score, competency and valid-until date, what is still needed, and open / overdue assignments; as PDF (with a *Still needed for competency* table) or CSV. API: `GET /api/export/class-report?organization=&format=pdf|csv`.
10. **CPR Guide:** the adult CPR sequence (2025 American Heart Association guidelines) that the Live Session checklist follows, what the camera measures versus what the trainer observes, and notes for children and infants.

### Camera setup

- Place the camera to the side of the trainee or at about 45°, so the shoulder, elbow and wrist of the arm nearest the camera are clearly visible.
- Use even lighting and a plain background; avoid a bright window behind the trainee.
- Use a firm chest prop (high-density foam, stacked cardboard or a rolled towel) with a visible target mark, or a classmate lying on the floor as a **human dummy**. Only one person is tracked: the pose model looks for up to two people, never picks a person lying down, keeps following the same rescuer and uses only the rescuer's hands. The video then shows *1 person tracked, dummy ignored*.
- With a graphics chip (GPU) the more precise full pose model is used (`public/mediapipe/models/pose_landmarker_full.task`); otherwise the lite model runs on the CPU.
- **Simultaneous tracking:** the body model and the hand model each run in their own background thread (`src/vision/visionWorker.ts`), at the same time. The page only hands over the newest camera frame, so buttons, timer and coaching never wait for the models; hands are checked about 15 times a second and the camera is asked for **60 FPS** (Settings → Camera; databases on the old 30 FPS default are moved to 60 once, a custom rate is kept). The status on the video shows the frame rate and the time from camera frame to result. Older browsers without module workers fall back to running both models on the page; setting `localStorage.life_tracking_on_page = "1"` forces that mode for troubleshooting.
- The elbow angle is measured in 2D, so it is most accurate when the arm is roughly side-on to the camera. A frontal view makes bent arms look straighter.

## How scoring works

- **Elbow angle:** the shoulder–elbow–wrist angle, smoothed over a few frames. The elbow counts as locked at or above the lock threshold (default 160°). If the elbow cannot be seen, the compression is **unscorable**: it is reported separately and is neither counted as locked nor as wrong.
- **Compressions:** detected as peaks in the wrist's vertical movement (time-based windows, so results do not depend on frame rate). Peak times are refined between frames.
- **Rate (BPM):** median of the last few intervals (default 4). A pause longer than 1.5 s (for example rescue breaths) starts a new run, so the first compressions afterwards are not marked slow.
- **Correct compression:** elbow locked **and** rate within 100–120 BPM.
- **Accuracy:** correct ÷ scorable compressions. **Pass** when accuracy ≥ the pass mark (default 80 %).

The arm nearest the camera is chosen when the session starts and stays fixed unless it disappears for more than a second.

## Settings

Edited on the Settings page (admin only). The server rejects values outside these ranges.

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `angle_threshold` | 160 | 120–180 | Elbow lock angle (°) |
| `smoothing_window` | 5 | 1–20 | Frames averaged for the angle |
| `visibility_threshold` | 0.5 | 0.1–1 | Minimum landmark visibility |
| `min_peak_distance_ms` | 400 | 200–1000 | Minimum time between compressions |
| `peak_prominence` | 0.012 | 0.002–0.2 | Minimum wrist movement (fraction of frame height); calibrated for a webcam 1.5–2.5 m away |
| `bpm_window_intervals` | 4 | 2–10 | Intervals used for the live BPM |
| `bpm_min` / `bpm_max` | 100 / 120 | 60–120 / 100–160 | Target rate |
| `session_duration_sec` | 120 | 30–600 | Session length |
| `pass_mark_pct` | 80 | 50–100 | Accuracy needed to pass |
| `metronome_bpm` | 110 | 80–140 | Metronome speed |
| `refresher_days` | 180 | 30–730 | How long a competency assessment stays valid before a refresher is due |
| `camera_width` × `camera_height` @ `camera_framerate` | 1280 × 720 @ 30 | | Requested camera mode |

## Testing and Chapter 4 evaluation

```bash
npm test                 # server API tests, vision unit tests, evaluation-script tests
```

- `server/test/` – authentication and lockout, roles, session saving, settings validation, date filters, CSV and certificate escaping (runs against a temporary database).
- `dashboard/src/vision/*.test.ts` – angle maths, elbow smoothing and visibility gaps, cadence on synthetic signals at 90/110/130 BPM (with noise, pauses, rate changes and different frame rates), scoring rules, side lock and coaching cues.

### Measuring accuracy against an observer

1. Run practice sessions while an observer (or a video recording) notes, for each compression, whether the elbows were locked, and the reference rate (for example from a metronome).
2. **Reports → Per-compression data → CSV** (admin), optionally for one session. (The PDF version is for reading and printing; the script needs the CSV.)
3. Create a label sheet with one row per detected compression:
   ```bash
   node scripts/evaluate.mjs --template life_test_data_2026-11-25.csv --session 12 > labels.csv
   ```
   Fill in `observer_locked` (Yes/No), `reference_bpm` and, optionally, `condition` (for example `good light 2 m`, `dim light`, `3 m`, `45 degrees`). To measure missed or extra detections, label by `timestamp_ms` instead of `compression` number.
4. Compute the results:
   ```bash
   node scripts/evaluate.mjs life_test_data_2026-11-25.csv labels.csv
   ```
   This prints the confusion matrix, accuracy, precision, recall, specificity and F1 for elbow lock and for correct compressions; BPM MAE, RMSE, bias, the share within ±5 BPM, Pearson r and a paired t-test; and the same measures for each test condition. Add `--json` for machine-readable output.

### Procedure adherence and performance

**Reports → Sessions → CSV** gives one row per session with the scores, CPR mode, cycles, skipped breaths, pauses over 10 s, hands-stacked %, the procedure score, every procedure item (Yes / No / N/A), the missed items, and the average frame rate and inference time. Then:

```bash
node scripts/evaluate.mjs --procedure life_sessions_export.csv
```

prints the mean and SD of procedure adherence, how often each item was missed (sessions and people), and the frame-rate and inference-time statistics. Self-practice sessions are left out unless `--include-self-practice` is given. The Sessions PDF shows the same missed-item table. For figures that match this trainer-supervised set in the app, switch the Dashboard to **Supervised**.

### Questionnaire (ISO/IEC 25010)

Print `docs/evaluation/questionnaire.html` (or `Project_LIFE_Evaluation_Questionnaire.pdf` in the repository root): 24 items, FS1–PO4. Enter each form as one row of `docs/evaluation/likert-responses-template.csv` (`group` = Trainee or Trainer), then:

```bash
node scripts/evaluate.mjs --likert responses.csv
```

prints the frequencies, weighted mean, SD and interpretation (paper Table 5) per item, per characteristic, overall and per group.

The same questionnaire can be answered **in the app**: every trainee and trainer opens **Evaluation Survey** in the menu (one response per account, which they can update). Admins see the results on the *Results* tab, scored exactly like the script, and can download the responses in the template format above to run `evaluate.mjs` on them.

Trainers and admins can edit, add (for example `US5`), reorder, remove and restore statements on the **Edit statements** tab. The six characteristics stay fixed. Removed statements are left out of the results and the CSV (their answers are kept), and **Restore defaults** brings back the original 24. Chapter 3 describes the 24 default statements, so record any change you make for the evaluation.

## Emergency offline mode

If there is no internet, the server stops, or the network fails in the middle of training, L.I.F.E. keeps working on every computer that has opened it once while online, with every page and function:

- A service worker (`dashboard/offline/sw-template.js`, written to `dist/sw.js` by the build) stores the whole dashboard and the MediaPipe runtime and models (about 45 MB) in the browser. The top bar shows **Offline ready** once everything is stored; pages are always fetched from the server first, so updates arrive at once.
- **Local copy of the records** (`dashboard/src/offline/responseCache.ts`, IndexedDB): every record the app reads (trainees, sessions, Dashboard and Analytics figures, competency, quiz, survey, messages, announcements, sections, settings, activity log) is also saved in the browser for the signed-in account. Right after signing in online, and every 5 minutes, the records of every page in that account's menu are read in the background (`offline/warmup.ts`), so each page also opens offline, including ones never visited on that computer. Offline, the pages show this copy instead of an error; trainee searches and History filters are worked out from the saved lists.
- **Signing in offline** (`offline/offlineLogin.ts`): any account that signed in on that computer while online during the last 30 days can sign in offline with its usual username and password. Only a PBKDF2-SHA-256 check value of the password is kept, never the password. The last account used (within 14 days, not signed out) still opens by itself.
- **Changes made offline are kept and sent later** (`offline/changeQueue.ts`, IndexedDB): Live Session and practice results (session outbox), quiz attempts (scored when they reach the server, because the answer key stays there), survey answers, messages (text), pin/unsend/remove, trainer observations, weekly goals, trainee edits, announcements, settings and session deletions. The page shows the change at once and the local copy is updated; sessions recorded offline also appear in History, marked "not uploaded yet". When the server answers again everything is sent in order, by the account that made it. A change the server refuses is listed in a banner with the reason.
- A **Working offline** banner and top-bar chip show the date of the local copy and how many items are waiting. The server is checked every 8 seconds; when it answers, the app signs in again by itself (with the password typed at the offline sign-in, kept for that browser tab only and removed once used), sends what is waiting and refreshes the copy. If it cannot sign in by itself, it asks to **Sign in again**; nothing saved offline is lost.
- Only the server can do some things: create accounts or reset passwords, upload files, make PDF/CSV reports and backups. Offline these say so plainly and work again when the connection returns.
- Signing out stops the automatic opening; the account's copy stays so that person can sign in offline later. **Remove offline data** on the sign-in page deletes every offline sign-in and copy in that browser (sessions and changes not sent yet are kept). Offline mode only works in the built app (`npm start`, the desktop shortcut or the online site), not in `npm run dev`.

## Emergency server (everyone keeps working during an outage)

Offline mode keeps one computer going. When the online site cannot be reached at all (no internet at the venue, or the hosting is down), a training laptop can run **the whole system for everyone** on a copy of the online data, and send every change back when the online site returns.

**Prepare once, while the internet works** (on the training laptop, in the `LIFE` folder):

1. Double-click **`run_emergency.bat`** (or run `npm run emergency`).
2. Type the online site address, an admin username and its password. The laptop is linked (a link key is saved in `database/emergency/link.json`; the password is not stored) and downloads a copy of all the data.
3. Close the window. Every later start while online sends any changes still waiting on the laptop and refreshes the copy, so run it now and then (for example before each training day) to keep the copy current.

**During an emergency:**

1. Double-click **`run_emergency.bat`** on the laptop. If the online site cannot be reached it starts with the last copy.
2. Everyone signs in with **their usual username and password** and can use every function: trainees, sections, Live Session and practice with the camera, History, reports, quiz, survey, messages, accounts and settings.
3. Other phones and computers join the laptop's Wi-Fi or phone hotspot and open the **https** address shown in the window (for example `https://192.168.1.25:3443`). Accept the security warning once: the laptop uses its own certificate, and browsers allow the camera only over HTTPS. The laptop itself uses `http://localhost:3001`.
4. A top-bar **Emergency server** chip and a banner show which copy is in use.

**When the internet returns:** the emergency server checks the online site every minute and sends the changes by itself. The banner then says **The online site is working again** with a link back; everyone returns to the online site.

How the changes are merged (`server/lib/emergencySync.js`, `server/routes/emergency.js`):

- The laptop keeps the copy it started from (`base.db`) next to the one it runs on (`working.db`), and sends only the rows added, changed or deleted, table by table.
- Rows created on the laptop get ids far above the online ones (from 10,000,000), so the online site may also be used during the outage without collisions.
- The online site merges per column: an offline change is applied only where the online value is still the one the laptop started from. A value changed on both sides keeps the online value; a record deleted offline is kept if it was changed online or if records were added to it online (for example a session recorded online for a trainee deleted on the laptop); a record that points to something deleted online is left out. The whole merge is one transaction, and sending the same changes twice changes nothing.
- Every upload is written to `database/emergency/reports/` (what was added, changed and deleted, and any change not applied). Admins see the number not applied in the banner.
- Photos and files attached to messages on the laptop are uploaded before the messages that use them. Files attached online before the outage are not copied to the laptop.
- The emergency server never uses the Turso cloud storage, and creating a new link (`npm run emergency:link`) disconnects the previous laptop. `npm run emergency:status` shows the copy's date and any unsent changes.
- Use one emergency laptop at a time. `database/emergency/` holds personal data and the link key: it is not committed to Git.

## Data, backups and privacy

- Database: `database/life.db` (SQLite in WAL mode, so a crash or power cut cannot corrupt it). Not committed to Git.
- **Settings & Backup → Data & backup** (admin):
  - **Download backup** gives a consistent copy of the whole database (`life_backup_<time>.db`) made at that moment, including all trainee self-practice. The Dashboard has the same button. This is the file to keep on a USB drive or in a cloud folder, especially online, where the server's disk is not permanent.
  - **Download JSON** gives every record as one readable file (trainees, accounts without password hashes, settings, every session with its compression-by-compression record and trainer observation, quiz attempts, practice assignments, survey responses, announcements and the activity log).
  - **Backups on this server** lists the copies in `database/backups/` (manual, daily automatic and pre-upgrade safety copies) with a download button for each; **Save a copy now** writes a new one there.
- **Restoring a backup:** stop L.I.F.E., then run `npm run restore -- <file>` to check the file (it prints how many trainees, accounts and sessions it holds) and `npm run restore -- <file> --yes` to restore it. It accepts a downloaded `.db` backup, a file from `database/backups/`, or a **Turso cloud-snapshot export** (a copy of the online database holding the `life_snapshot_*` tables). The current `database/life.db` is first saved as `database/backups/life_before_restore_<time>.db`.
- The server also makes an automatic backup once a day (`database/backups/auto_YYYY-MM-DD.db`) and keeps the newest 14. Manual backups are never deleted. Set `LIFE_AUTO_BACKUP=0` to turn this off.
- Only metrics are stored (times, BPM, elbow angles, lock state, procedure checklist). No images or video are saved; pose detection runs in the browser and the camera picture never leaves the device.
- Passwords are hashed with bcrypt. Sign-in uses a JWT signed with a random secret generated on first start (`server/.jwt_secret`, not committed). Changing a password or deactivating a user signs them out everywhere.

## Online copy on Render (optional)

The repository includes a Render Blueprint (`render.yaml`). See [docs/deploy-render.md](docs/deploy-render.md) for the steps. On Render's free plan the disk is wiped at every restart, redeploy or sleep; to keep trainees, accounts and sessions until you delete them, add a free [Turso](https://turso.tech) database by setting `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` (the server saves a copy after every change and restores it at start). A paid plan with a disk also works. Online admin sign-in: **admin** with the `LIFE_ADMIN_PASSWORD` value (the Blueprint generates one; see it under the service's **Environment** in Render). There is no built-in online password because the repository is public; without the variable a one-time password is printed in the logs. The local default `admin123` is never used online.

## Development

```bash
npm run dev    # API with auto-restart + dashboard with hot reload at http://localhost:5173 (one command; Ctrl+C stops both)
```

Environment variables (server): `PORT` (3001), `HOST` (127.0.0.1), `LIFE_DB_PATH` (database file, relative to `database/`), `JWT_SECRET` (optional, at least 32 characters), `LIFE_SECRET_PATH`, `LIFE_AUTO_BACKUP` (`0` disables daily backups), `LIFE_CLOUD_FILES_MB` (most space attached files may use in Turso, default 4096), `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` (optional permanent online copy in Turso, see `server/lib/cloudSync.js`).

The MediaPipe pose model and WebAssembly runtime are bundled in `dashboard/public/mediapipe/` and served locally; nothing is downloaded at run time.

## Project structure

```
LIFE/
├── run_life.bat, start_life.js, package.json   Launcher and project-wide scripts
├── server/                Express API
│   ├── index.js           Entry point (security headers, CSP, static dashboard)
│   ├── db.js              better-sqlite3 connection, migrations, backups
│   ├── seed_admin.js      First admin account
│   ├── lib/               Validation, escaping, JWT secret; shared CPR logic also used by the app:
│   │                      ccf, fatigue, procedure, analytics, quiz, competency, assignments, progress (tips, badges)
│   ├── middleware/        Authentication and roles
│   ├── routes/            auth, trainees, sessions (+ bulk delete), live, stats (+ analytics, competency), export (+ class report),
│   │                      settings (+ backups), users, me (trainee self-service), quiz, assignments, survey, announcements, audit, health
│   └── test/              API tests
├── dashboard/             React + TypeScript + Vite
│   ├── public/mediapipe/  Pose model and WASM runtime (offline)
│   └── src/
│       ├── api/           API client, types, offline session outbox (IndexedDB)
│       ├── components/    Layout, camera view, feedback, live monitor, summary, shared UI
│       ├── hooks/         Auth, outbox sync, preferences
│       ├── pages/         Login, Dashboard, Analytics, Live Session, My Progress, Trainees, History,
│       │                  Reports, CPR Quiz, Evaluation Survey, Announcements, Activity Log, Settings
│       ├── utils/         Formatting, metronome
│       └── vision/        camera, pose, angle, cadence, scoring, coach, pipeline (+ unit tests)
├── database/schema.sql    Database schema
├── scripts/evaluate.mjs   Accuracy evaluation for Chapter 4
├── scripts/restore-db.mjs Restore a .db backup or a Turso cloud-snapshot export (npm run restore)
├── docs/                  Calibration, camera setup and known limitations (calibration-and-limitations.md)
└── docs/brand/            Original emblem (logo-source.jpg); web sizes live in dashboard/public/brand/
```

## Acknowledgments

MediaPipe Tasks Vision, React, Vite, Recharts, Express, better-sqlite3, Inter (bundled font).
"# L.I.F.E" 
