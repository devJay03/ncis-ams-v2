# NCIS-AMS

NCIS-AMS is a single-PC Windows app for recording time in and time out with an ACS ACR122U USB reader. Electron and SQLite ship with the app, so attendance works offline without a separate database server.

## Install and use

1. Run `NCIS-AMS-Setup.exe` from the `release` folder, open **NCIS-AMS**, and sign in with your local administrator account. See [Local accounts](#local-accounts) for first-run setup.
2. Connect the ACR122U. The app checks the scanner after sign-in and when it restores a remembered session. If the scanner is unavailable, reconnect it or select **Retry Connection**. If Windows does not recognize the reader, check Device Manager and the Windows Smart Card service, or install the appropriate [ACS driver](https://www.acs.com.hk/en/driver/3/acr122u-usb-nfc-reader/).
3. Test representative student IDs on **Reader** before assigning cards. Remove and tap each ID at least three times and compare the UIDs. Use cards that return a stable UID. The ACR122U supports compatible 13.56 MHz cards. A 125 kHz card cannot be read by this model.
4. Create a schedule in **Schedules**. In **Attendees**, select **Add Attendee**, tap an RFID card, and enter the attendee’s ID number, name, schedule, and type. Middle initial, suffix, phone number, and email are optional.
5. Open **Edit** to change an attendee’s details or schedule. Use **Rescan RFID** to capture a card in either form. Remove any card still on the reader before tapping again. **Cancel Rescan** restores the prior UID and form values. **Delete** is available for archived attendees and permanently removes their profiles and attendance history after confirmation.
6. Open **Attendance** to scan cards. An attendee’s first tap records time in. Each later tap on the same Manila calendar date records or updates time out. Remove the card between taps. **Go to Dashboard** leaves the live scanner and keeps the saved records. Returning to Attendance restores the current date’s records.
7. Open **Reports → OJT Report** to issue a weekly PDF. The PDF footer shows its generation time in Manila and its reference code. **Verify Report** uses that code to retrieve a matching local issuance and its original PDF. Compare the original with the copy you received.

## Local database

Electron opens `attendance.sqlite3` under `app.getPath('userData')`, normally `%APPDATA%\RFID Attendance` on Windows. SQLite uses WAL journaling and enforces foreign keys. Close the app before copying the database for a manual backup. Store future captured image files under the same persistent user-data directory, for example under `attendance-images\`, and save only path references in SQLite.

Schema version 7 uses SQLite's `PRAGMA user_version`. A fresh database has ten application tables. Attendees default to Active. **Archive** pauses RFID recording and excludes selected attendees from new reports and attendance totals. **Restore** resumes scanning and report inclusion. The **Records** view retains saved attendance until permanent deletion. Previously issued report snapshots and original PDFs remain available through verification.

| Table | Data and constraints |
| --- | --- |
| `users` | Unique usernames, password hashes, active status, and the `admin` or `operator` role. |
| `schedules` | Unique weekly templates with independent weekday time pairs. Both fields must be empty for an unscheduled day. A scheduled day requires two valid times with the end later than the start. |
| `years` | Unique academic year titles, ordered dates, and at most one current year. |
| `rfids` | Unique inventory UIDs stored as text. The reader uses uppercase hexadecimal bytes and preserves leading zeros. |
| `attendees` | Unique school IDs and optional unique RFID assignments. The editor requires a schedule and attendee type. Middle initial, suffix, text phone number, and email are optional. Legacy records can have an unassigned type or schedule. Card confirmation enrolls the UID in inventory before assignment. |
| `attendances` | One genuine row and one Developer Mode test row per attendee and date. Archived and soft-deleted rows keep their daily keys. A hard delete of an attendee cascades to attendance, and the desktop workflow keeps historical data. |
| `holidays` | Unique names, ordered date ranges, and nullable applicability flags for OJTs, instructors and faculty. |
| `images` | Image path references with `time_in` or `time_out` type and an `is_archived` flag. A hard delete of the attendance row cascades to its images. |
| `settings` | Unique text keys and values. The `ncis.desktop.session_state` key preserves historical roster and session metadata. The `ncis.desktop.attendance_context.*` prefix holds the schedule and remarks saved with each scan, along with legacy report attribution. |
| `issued_reports` | Immutable OJT issuances with a unique reference code, reporting dates, generation timestamp, attendance snapshot, template SHA-256, original PDF bytes and PDF SHA-256. |

Dates use `YYYY-MM-DD` and daily times use 24-hour `HH:mm:ss`. Attendance uses the assigned schedule for the Manila weekday. The first tap saves the schedule times used for both remarks. Time in through 15 minutes after the scheduled start is On Time. Later arrivals are Late. Time out before the scheduled end is Undertime, from the scheduled end through 15 minutes afterward is On Time, and beyond 15 minutes is Overtime. Overtime is a time-based remark only. A card with no assigned schedule or a non-working day receives feedback and creates no attendance row.

### Upgrading an existing desktop database

Startup creates a consistent `attendance.sqlite3.pre-v7-<id>.bak` beside any populated database before migration. It applies the schema and data changes in one transaction. Upgrading from version 2 adds attendee profile columns in place and preserves existing attendance, images, and report attribution. The migration derives a middle initial and copies recognizable phone or email values from the legacy contact field. The original middle names, contact values, and numeric type and suffix codes remain in the database. Select an attendee type the next time you save a legacy attendee.

### Database Management

**Settings → Database Management → Backup Location** controls where the app stores backups. The default folder is the `backups` subfolder of the app’s persistent data directory. Changing the folder leaves previous backups in place. Backup location and window size are saved in `desktop-preferences.json` alongside the database.

**Backups** lists manual and automatic SQLite snapshots in the configured folder. **Create Backup** saves a complete snapshot, including committed WAL data and original issued PDFs. Store backups securely. To restore, disable Developer Mode and use **Settings → Database Management → Restore from File**. Restore and resets require the administrator password and a verified recovery backup in the selected folder. Resets also require typing `RESET`. **Reset Attendance Records** removes attendance, associated image records, and issued reports. **Reset Database** clears operational data and keeps the current administrator account. After restoration, use the credentials from the snapshot if they differ.

**Download SQL Backup** exports a portable SQL snapshot with production attendance and issued PDFs. The SQL format excludes test data, remembered sign-in tokens, and opaque legacy settings. **Restore from File** also accepts compatible NCIS-AMS SQL backups. SQL import retains existing report issuances, merges incoming issuances, and rejects conflicting reference codes. SQL files have a 128 MiB limit.

**Settings → Display Settings** shows the window sizes that fit the current monitor’s usable area, accounting for scaling and window borders. On smaller displays, use **Fit to screen** or **Fullscreen**.

When upgrading older desktop databases, the migration converts legacy students to attendees, cards to inventory and assignments, and class check-ins to Manila daily attendance. It resumes the active class and retains report attribution. The old student editor stores a single display name, which migrates intact into `fname` with an empty `lname`. Structurally compatible source tables with approved names are retained under `ncis_source_*` during the upgrade. Obsolete source tables stay available for review.

The MariaDB dump is not imported. Existing SQLite schedule details can be mapped from a named weekday or its three-letter abbreviation and a `time_in`/`time_out` pair. Numeric day codes and competing periods require review. The upgrade also recognizes the legacy image field `is_archive`. Legacy timestamps with explicit offsets are converted to UTC. Offset-free timestamps are interpreted in Manila. Existing setting keys and values and attendee type and suffix codes are preserved.

If the upgrade finds duplicate local attendance dates, conflicting weekdays, broken references, or incompatible data, it rolls back and shows the conflict and backup location. Resolve the source conflict before restarting. For the previous app version, restore the pre-upgrade backup while the app is closed.

### Local accounts

On a fresh database, initialization creates the local administrator `admin` with the initial password `admin`. It preserves existing accounts and passwords. The Electron main process verifies active administrators with salted scrypt before granting access to attendance. Attendance records stay in the database when you sign out. To resume scanning, sign in and open Attendance.

**Change the initial password before production deployment.** Open the app once to initialize the database, close it, then run the following from a built source checkout with dependencies installed in PowerShell. Run it as the Windows user who will run the app. If the app uses a custom user-data directory, substitute its database path. The password prompt is masked and the password passes to Node through standard input.

```powershell
$newAdminPassword = Read-Host 'New administrator password (at least 12 characters)' -AsSecureString
$rotateLocalAdmin = @'
const fs = require('node:fs')
const Database = require('better-sqlite3')
const { hashLocalPassword, rememberedSessionKey } = require('./dist-electron/electron/database')
const password = Buffer.from(fs.readFileSync(0, 'ascii').trim(), 'base64').toString('utf8')
if (password.length < 12 || Buffer.byteLength(password) > 1024) {
  throw new Error('Use at least 12 characters and at most 1024 UTF-8 bytes.')
}
const db = new Database(process.argv[1], { fileMustExist: true })
try {
  db.transaction(() => {
    const result = db.prepare('UPDATE users SET password = ? WHERE username = ? AND role = ?')
      .run(hashLocalPassword(password), 'admin', 'admin')
    if (result.changes !== 1) throw new Error('The admin account was not found.')
    db.prepare('DELETE FROM settings WHERE key = ?').run(rememberedSessionKey)
  }).immediate()
} finally {
  db.close()
}
'@
try {
  $adminPasswordBytes = [Text.Encoding]::UTF8.GetBytes([Net.NetworkCredential]::new('', $newAdminPassword).Password)
  [Convert]::ToBase64String($adminPasswordBytes) | node -e $rotateLocalAdmin (Join-Path $env:APPDATA 'RFID Attendance/attendance.sqlite3')
} finally {
  if ($adminPasswordBytes) { [Array]::Clear($adminPasswordBytes, 0, $adminPasswordBytes.Length) }
  $newAdminPassword.Dispose()
}
```

Upgraded databases can contain preserved bcrypt or Argon2 password hashes. Reset those credentials to scrypt before signing in. Desktop sign-in currently supports active administrators.

**Remember me** is off by default. It stores a Windows-encrypted token in the existing `settings` table for up to 30 days. The app checks the token and the account before restoring the session. Logging out revokes the token, and changing the password or disabling the account invalidates it. Without secure OS storage, sign-in lasts until the app closes. No schema version bump is required.

The login screen, sidebar, and title bar bundle the official logo at `src/assets/ncis-ams.png` for offline use.

## Build on Windows x64

Install Node.js 22 or newer, Python supported by node-gyp, and Visual Studio 2022 Build Tools with **Desktop development with C++** and a Windows SDK.

```powershell
npm ci
npm test
npm run dev
npm run dist
```

`npm ci` prepares and rebuilds the PC/SC binding for Electron. The preparation step lets Windows manage the Smart Card service and lets the app retry without elevation if PC/SC is unavailable. The bundled SQLite binding uses Node-API. The x64 NSIS installer is written to `release/NCIS-AMS-Setup.exe` and is unsigned by default. The packaged executable keeps the filename `RFID Attendance.exe` so existing shortcuts can still find it.

To regenerate desktop icons, copy `docs/images/icon.png` to `src/assets/ncis-ams.png`, run `npm run tauri -- icon src/assets/ncis-ams.png`, and copy `src-tauri/icons/icon.ico` to `build/icon.ico` for Electron.

## Desktop development

Run `npm run dev` for the Electron desktop app with sign-in, SQLite, and RFID. It compiles the Electron main process and preload, starts Vite at `http://127.0.0.1:3000`, and opens the window once Vite is listening. Keep the command running while you edit React or CSS. React Fast Refresh usually preserves component state. Some edits reload the page in the same window. Restart the command after changing the Electron main process, preload, native bindings, or startup scripts.

`npm run tauri dev` is a compatibility alias for `npm run dev`. For a renderer preview, use `npm run dev:frontend` in a browser or `npm exec -- tauri dev` for the native Tauri shell. Sign-in, RFID, and SQLite use the Electron bridge. Run one of these launch commands at a time because they share a strict port.

`npm run build` creates the static build. `npm run dist` creates the Windows installer, whose window loads the bundled renderer from disk. The legacy `npm run tauri build` command still builds that same Windows installer.

The first `npm run dev` or `npm run dist` downloads and verifies a pinned LibreOffice installer (about 360 MiB) for OJT PDF export. Setup keeps the staged converter in `build/ojt-converter/runtime` and removes the downloaded installer after staging succeeds. To prepare it separately, run `npm run prepare:ojt-converter`. The Windows installer bundles the converter, its license and source notices, and `docs/templates/attendance_report.docx`. Export runs locally in the installed app without an internet connection or a separate Office installation.

### OJT attendance test data

Use an initialized development database at `build/ojt-attendance-test/attendance.sqlite3`. It must already have one active schedule with 08:00 to 17:00 on Monday through Friday and no weekend hours. The seed uses the existing schedule and the OJT holiday calendar. You can pass another initialized database under `build/ojt-attendance-test` as the last argument to either seed command.

```powershell
npx tsc -p tsconfig.electron.json
node scripts/seed-ojt-attendance.cjs seed
npm exec -- electron scripts/verify-ojt-attendance.cjs
node scripts/seed-ojt-attendance.cjs cleanup
```

The fixture covers October 5 to November 27, 2026 in Manila time. The seed marks all scans as Developer Mode test records and tracks its attendees, cards, and scans in the same database. Cleanup removes the tracked records and can still remove the fixture attendees and cards after a normal Developer Mode reset clears test scans. Clean up before reseeding after a reset. Official weekly reports exclude simulated scans, so the verifier replays the fictional fixture in an in-memory database to check reports, PDF pagination, and reference-code lookup.

## Hardware and installation acceptance

1. Sign in with the ACR122U connected and its surface empty. Check that the dashboard shows the reader as connected. Repeat by reopening the app with **Remember me** enabled.
2. Unplug the reader and open **Add Attendee**. Check that **No Scanner Detected** appears and that **Retry Connection** is disabled while checking. Reconnect the reader and confirm that the tap prompt returns and accepts a card.
3. Unplug the reader again after capturing a card. Check that the captured UID and any form changes persist. Select **Rescan RFID**, reconnect the reader, and confirm that a fresh tap replaces the captured UID. Try leaving the card on the reader during a rescan, then remove it and tap again. In a test environment, repeat with a Windows Smart Card service or reader failure and verify the same recovery.
4. Test each representative ID for UID stability in **Reader diagnostics**. On a second Windows PC, run the installer and repeat the reader and UID checks offline.
5. Register an attendee with a leading-zero ID number and a saved schedule. Confirm both in the list. Try the same card and ID number on a second attendee and check that each duplicate is rejected. Edit the original attendee and verify that saving with the existing card works before replacing it. Confirm that deleting an unreferenced attendee succeeds and deleting an attendee with attendance history is blocked.
6. Open a session. Tap the enrolled student’s card twice. Check that the first tap is recorded, the second shows **Already recorded**, and the report shows one record at the original tap time.
7. Tap an unregistered card and a registered card belonging to someone outside the roster. End the session and tap again. Check the three corresponding scanner messages.
8. Reopen the app and confirm the saved record is visible in **Reports**. Filter to the class and date, export the CSV, and open it in Excel.
