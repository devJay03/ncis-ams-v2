# NCIS-AMS Screen Patterns

Use route names already defined by the repository. The paths below are examples for a new shell. Keep navigation visible for screens that exist, and mark only the current item as active.

| Screen | Example route | Pattern |
| --- | --- | --- |
| Dashboard | `/` | Banner, up to four equal-height metric cards, and a wide Recent Attendance panel beside Reader and Active Session status. Use a trend panel only when real historical data exists and the task calls for it. |
| Students | `/students` | Table card with search, optional section filter, and Add Student when available. Typical columns are Student Code, Name, Section, and Card Status. Use a separate details view for longer records. |
| Classes | `/classes` | Subject and section list with a primary create action when available. The details view shows class identity first, followed by the roster and session history where available. |
| Card Registration | `/card-registration` | A student-selection card beside a reader panel. Make the next step apparent through Select student, Present card, then Confirm assignment. Handle disconnected readers, failed scans, already-assigned cards, and successful assignments. |
| Attendance | `/attendance` | Put class selection, the active session, and Start or End Session above the live feed. Keep reader status and the latest scan result visible while attendance is running. |
| Reports | `/reports` | Date, subject, and section filters above results. Place Export CSV in the results toolbar when available. Use a descriptive empty state when filters return no records. |

## Data lists and details

- Use one toolbar with the main action, search, and filters relevant to the view. Use buttons for sortable headers and expose their sort state. Show pagination when the list needs multiple pages and keep counts consistent with active filters.
- Keep names and identifiers readable. Use text badges for status and compact row actions with accessible names. On narrow windows, preserve access to every column and action through local table scrolling or an intentional compact view.
- Put the identity and most useful actions first on detail pages. Use label and value groups inside cards for student information, card assignment, roster, and session details as relevant.
- Use persistent form labels and put validation next to affected fields. Retain entered values after a recoverable error. Return keyboard focus after closing dialogs.

## RFID and attendance feedback

| State | How the UI should present it |
| --- | --- |
| Reader connected | A text status beside the reader name. Show a scan instruction only when a supported scan workflow is active. |
| Reader unavailable | A clear message and a retry action when supported. Disable reader-dependent actions and keep unrelated screens usable. |
| Ready to scan | Visible active class and session, with a short instruction to tap the card. |
| Attendance recorded | Display student name and time. Update the recent activity and counts based on confirmed records. |
| Already recorded | Show the previous time when available. Keep the recorded count unchanged. |
| Unregistered or outside class | Show which condition occurred and leave attendance records unchanged. |
| Session closed | Display No active session and place the available start action next to it. |

Use a polite live region for changed scan status and keep keyboard focus on the instructor's current control. Keep automatic updates from reordering focused controls. Reserve raw card UID display for diagnostics or workflows that require it.
