# RFID Attendance

RFID Attendance is a single-PC Windows app for checking students into class with an ACS ACR122U USB reader. Electron ships with the app. Student records, card assignments, rosters, sessions, and check-ins are stored in SQLite, so attendance works offline.

## Install and use

1. Run `RFID-Attendance-Setup.exe` from the `release` folder and open **RFID Attendance**.
2. Connect the ACR122U. Open **Reader** and check that the app shows the reader as connected. If Windows does not recognize the reader, check Device Manager and the Windows Smart Card service, or install the appropriate [ACS driver](https://www.acs.com.hk/en/driver/3/acr122u-usb-nfc-reader/).
3. Test representative student IDs on **Reader** before assigning cards. Remove and tap each ID at least three times and compare the UIDs. Use cards that return a stable UID. The ACR122U supports compatible 13.56 MHz cards. A 125 kHz card cannot be read by this model.
4. Add students in **Students**, then create a subject and section in **Classes** and select its roster.
5. In **Students**, choose **Register card** beside a student, tap the ID, and confirm the captured UID. A student has one active card. Use **Replace card** to switch cards.
6. In **Attendance**, select a class and start a session. End the session when you finish. The roster is copied when a session starts, and an open session resumes after a restart. Close the active session before testing cards or changing card assignments.
7. In **Reports**, filter by date, subject, or section and export to CSV. Both date bounds are inclusive in the PC’s time zone. When importing the CSV into Excel, set **Student Number** to Text if numbers contain leading zeros.

The database is `attendance.sqlite3` in the app’s Electron user-data folder, normally `%APPDATA%\RFID Attendance`. Close the app before copying the database for a backup.

## Build on Windows x64

Install Node.js 22 or newer, Python supported by node-gyp, and Visual Studio 2022 Build Tools with **Desktop development with C++** and a Windows SDK.

```powershell
npm ci
npm run dev
npm run dist
```

`npm ci` prepares and rebuilds the PC/SC binding for Electron. The preparation step lets Windows manage the Smart Card service and lets the app retry without elevation if PC/SC is unavailable. The bundled SQLite binding uses Node-API. The x64 NSIS installer is written to `release/RFID-Attendance-Setup.exe` and is unsigned by default.

## Hardware and installation acceptance

1. Run the development app and verify the reader connects, disconnects, and reconnects. Test each representative ID for UID stability on **Reader**.
2. On a second Windows PC, run the installer and repeat the reader and UID checks. Open the app, disconnect the PC from the network, and use it with the USB reader.
3. Enroll a student and assign a card. Try assigning the same card to a second student and check that it is rejected.
4. Open a session. Tap the enrolled student’s card twice. Check that the first tap is recorded, the second shows **Already recorded**, and the report shows one record at the original tap time.
5. Tap an unregistered card and a registered card belonging to someone outside the roster. End the session and tap again. Check the three corresponding scanner messages.
6. Reopen the app and confirm the saved record is visible in **Reports**. Filter to the class and date, export the CSV, and open it in Excel.
