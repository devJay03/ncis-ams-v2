# NCIS-AMS Design Specification

Use TailwindAdmin's free React demo as a reference for composition, spacing, and component hierarchy. Apply the visual system to the NCIS Attendance Management System with its own branding, icons, and workflows.

## Screenshot analysis

| Reference | What to carry into NCIS-AMS |
| --- | --- |
| [Dashboard](screenshots/dashboard.png) | Persistent navy sidebar, shallow utility header, blue-toned banner, tinted summary cards, and a wide primary panel beside a smaller supporting panel. Use a wrapping card grid. |
| [Table](screenshots/table.png) | Toolbar above a bordered table, readable headers and row dividers, compact status pills, row actions, and pagination for longer lists. |
| [Form](screenshots/form.png) | Bordered cards group related fields. Labels sit above controls. Two peers share a row when space allows. |
| [Profile](screenshots/profile.png) | A wide identity card precedes two detail cards with clear label and value pairs. Apply this to Student Details and Class Details. |
| [Status list](screenshots/status-list.png) | A row of tinted count cards precedes the toolbar and records table. Apply this to Attendance and Reports when those counts are available. |

The screenshots share a low-elevation navy canvas, thin borders, rounded rectangles, strong blue selections, and muted blue-gray supporting text. Their browser chrome is outside the app frame. Use app-specific content and omit decorative demo illustrations, stock avatars, sample employees, sales metrics, and ticket features.

## App shell and spacing

| Element | NCIS-AMS target |
| --- | --- |
| Expanded sidebar | 264 px at wide desktop widths. Brand at top, grouped navigation below, 44 px minimum row height, 10 px row radius, and 18–20 px outline icons. Use solid blue for the selected row and distinguish keyboard focus from selection. |
| Utility header | Approximately 64 px tall. Keep the sidebar toggle at the left on narrower windows and working controls at the right. Show global search, notifications, or an account menu when those capabilities are wired. |
| Main content | Fill available width with 24–28 px padding at wide widths and 16 px on smaller windows. Use 20–24 px gaps between sections and let the content region scroll. |
| Page banner | Use a muted blue slab, 12 px radius, and 20–24 px padding. Show one page title plus a breadcrumb or an operational detail where helpful. |
| Cards and controls | Use 1 px borders and 12–14 px radii on cards. Use 8–10 px radii and a 40–44 px default height for input and button controls. Keep shadows subtle. |

Start with an expanded sidebar at 1200 px and wider. At about 1024 px, use a collapsed sidebar or a toggle. On smaller windows, use an on-demand drawer with Escape dismissal and focus return. Stack two-column cards when the content gets cramped, and let the table region scroll horizontally when needed. Verify at 1440 × 900, 1280 × 720, and 1024 × 768. Check a narrower window if the app permits resizing to one.

## Semantic color tokens

The reference screenshots were sampled at `#1C2536` for navy surfaces, `#25445E` for the banner, `#333F55` for separators, and `#5D87FF` for the blue accent. The following NCIS-AMS palette adjusts readable text and interactive fills. Map it to the repository's existing shadcn/ui token setup.

| Role | Dark theme | Light companion |
| --- | --- | --- |
| Canvas | `#182131` | `#F4F7FC` |
| Card and sidebar | `#1C2536` | `#FFFFFF` |
| Secondary surface | `#232D3F` | `#EAF0F8` |
| Card divider | `#333F55` | `#D4DDEB` |
| Input outline | `#74839D` | `#687B96` |
| Main text | `#F4F7FF` | `#182131` |
| Muted text | `#ADBBD0` | `#4B5D77` |
| Primary fill with white text | `#3B61CD` | `#345BC8` |
| Focus ring | `#9EBAFF` | `#345BC8` |
| Banner | `#25445E` | `#E2EFFB` |
| Info text on tint | `#A6BEFF` on `#263557` | `#23449D` on `#E6EEFF` |
| Success text on tint | `#73E0CD` on `#18434A` | `#09665A` on `#DDF5EF` |
| Attention text on tint | `#FFD585` on `#423822` | `#815008` on `#FFF1D1` |
| Error text on tint | `#FFAAA9` on `#442C39` | `#9F2939` on `#FCE8EC` |

Use dark on first launch unless a theme setting already exists. If the task includes a theme toggle, persist the preference locally and apply the full paired palette. Pair colors with labels or icons for reader and attendance status. Target 4.5:1 contrast for normal text and 3:1 for visual indicators required to identify controls or focus. Verify the actual rendered pairs, including hover and focus.

## Typography and components

- Use the project's bundled sans-serif font or the Windows system stack with Segoe UI. Use 24–28 px semibold page headings, 18–20 px semibold card titles, 14–16 px body text, and 12–13 px supporting labels. Use tabular numbers for counts and time columns.
- Use a single icon family already available in the project. Provide accessible names for icon-only actions and use initials for identity placeholders where needed.
- Use solid blue for the main action, outlined or quiet styling for secondary actions, and red for destructive actions. Provide meaningful hover, focus, disabled, and pending states. Confirm destructive actions where the workflow supports them.
- Use locally bundled fonts, images, and icons. The installed app must render its interface without a network connection.

## Source

- [TailwindAdmin React demo](https://react-free.tailwind-admin.com/)
- [Free upstream template and React source](https://github.com/Tailwind-Admin/free-tailwind-admin-dashboard-template)
- [Upstream license](https://github.com/Tailwind-Admin/free-tailwind-admin-dashboard-template/blob/main/LICENSE.md) applies to covered source. If reusing source, carry the upstream notice and confirm the terms of separately licensed assets.
