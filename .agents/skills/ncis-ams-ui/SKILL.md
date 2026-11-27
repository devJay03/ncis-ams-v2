---
name: ncis-ams-ui
description: Build or review the NCIS Attendance Management System desktop UI using its TailwindAdmin-inspired dark navy design. Use for ncis-ams React screens, sidebar and header, dashboard, students and classes, card registration, attendance, reports, tables, forms, detail views, and visual consistency reviews.
---

# Build the NCIS-AMS frontend

1. Read repository instructions and inspect the current routes, shared components, theme, and Tauri command interfaces.
2. Read [DESIGN.md](references/DESIGN.md) before editing. Use its theme tokens and shell rules for every screen. Open the matching screenshot linked in the design spec when checking layout and density.
3. For feature screens, read [SCREEN-PATTERNS.md](references/SCREEN-PATTERNS.md) and apply the matching pattern. Implement only the screens and behaviors requested.
4. Reuse the project's React, TypeScript, Tailwind, and shadcn/ui components. Put shared styles in the existing theme layer, common layout in shared components, and feature logic with its feature. Build with NCIS-AMS labels and locally bundled assets.
5. Use existing typed Tauri bindings for real reader and database state. For workflows that have yet to be wired, use explicit unavailable or empty states. Keep prototype fixtures clearly labeled and out of the normal production data path.
6. Verify the intended UI at wide and reduced desktop widths. Check keyboard navigation, focus, empty and error states, and the project's build. Report which checks you ran and which depend on the Windows app or reader.

