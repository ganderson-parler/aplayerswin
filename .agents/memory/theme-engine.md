---
name: Theme Engine Architecture
description: How the light/dark/system theme engine is wired — context placement, sync, and StatusBar mapping
---

# Theme engine architecture

## Core rule
`ThemeProvider` wraps the entire app **outside** `QueryClientProvider` / `AuthProvider` so the theme class is applied to `<html>` before auth loads. A separate `ThemeSync` component lives **inside** `AuthProvider` and syncs the server-stored preference once the user is authenticated (cross-device sync, best-effort).

**Why:** The flash-prevention inline script in `index.html` reads `localStorage` synchronously before React hydrates. `ThemeProvider` initializes its state from the same key (`lns_theme`) synchronously, so first render never contradicts what the script applied.

**How to apply:** When restructuring `App.tsx`, keep `ThemeProvider` as the outermost wrapper. `ThemeSync` must stay inside `AuthProvider` (needs `useAuth`).

## localStorage key
`lns_theme` — values: `"system" | "light" | "dark"`. Default: `"system"`.

## Capacitor StatusBar mapping
- `Style.Light` = light-colored icons → use on **dark** backgrounds
- `Style.Dark` = dark-colored icons → use on **light** backgrounds

So: `isDark ? Style.Light : Style.Dark`

**Why:** Capacitor's naming is from the status bar's own background color perspective, not the icon color. Easy to get backwards.

## API endpoints
- `GET /api/users/me/appearance` — returns `{ themePreference }`
- `PATCH /api/users/me/appearance` — body `{ themePreference: "system"|"light"|"dark" }`

## DB column
`user_profiles.theme_preference text NOT NULL DEFAULT 'system'` (migration 009_theme_preference.sql, already applied)

## Admin panel
Intentionally excluded from ThemeProvider — admin stays dark-only.
