# UI Design Rationale — Lions Not Sheep Brotherhood

## Design Philosophy

Lions Not Sheep Brotherhood is a premium single-community platform. The UI reflects a bold, masculine brand identity — dark backgrounds with Apple-inspired glassmorphism, LNS red/white/black brand palette, condensed uppercase headings, and clean functional layouts. Translucent surfaces with high backdrop blur create a premium iOS-like feel throughout. The design prioritizes content density on desktop and thumb-friendly navigation on mobile.

## Brand Identity

### Colors
- **Primary accent**: `hsl(0, 85%, 50%)` — LNS brand red, used for CTAs, buttons, and interactive highlights
- **Sidebar**: `hsl(220, 18%, 5%)` dark charcoal — always dark regardless of theme mode
- **Sidebar active states**: White/gray frosted glass highlights (not primary color) — `bg-white/10` with white accent bar
- **Light mode background**: `hsl(210, 11%, 96%)` cool slate — clean, professional
- **Dark mode background**: `hsl(220, 16%, 7%)` near-black — the premium "home" experience
- **Card surfaces**: Translucent glass with backdrop-blur — `hsl(0 0% 100% / 0.72)` in light, `hsl(220 14% 10% / 0.6)` in dark

### Typography
- **Body**: Barlow (`--app-font-sans`) — modern geometric sans-serif, weights 400–700
- **Headings**: Barlow Condensed (`--app-font-serif`) — bold, condensed, uppercase with wide tracking
- Headings use `font-serif tracking-tight font-semibold` via the base layer

### Logo
- Shield icon (`lucide/Shield`) in a red rounded square
- Wordmark: "LIONS NOT SHEEP" (Barlow Condensed, bold, uppercase) with "Brotherhood" subtitle

### Glassmorphism Design Language
- **Mobile header**: `backdrop-blur-2xl backdrop-saturate-[1.8] bg-background/60` with thin `border-white/[0.08]` border
- **Bottom tab bar**: Same frosted glass treatment as mobile header — matches iOS tab bar aesthetic
- **"More" bottom sheet**: `backdrop-blur-2xl bg-background/70` with visible blur-through
- **Feed cards**: `bg-card backdrop-blur-xl` with `border-white/[0.08]` — translucent glass surfaces
- **Notification badge**: Red with `shadow-[0_0_8px_rgba(220,38,38,0.5)] animate-pulse` glow — live-streaming indicator style

## The 6 Design Laws

### Law 1: Your Brand, Everywhere

The LNS brand identity is baked into the CSS custom properties and applied consistently across the member experience. Admin pages use a neutral palette for clarity.

**Implementation:**
- CSS custom properties in `index.css` define both light and dark palettes with glass-compatible alpha values
- `--primary: 0 85% 50%` (LNS red) is consistent across both themes
- `--card` uses alpha transparency for glass effect: `0 0% 100% / 0.72` (light), `220 14% 10% / 0.6` (dark)
- Sidebar always uses dark variant (`--sidebar: 220 18% 5%`) regardless of theme
- Sidebar active states use `bg-white/10` and `text-white` instead of primary tints — frosted glass look

**Where branding applies:**
- `AppShell.tsx` — sidebar brand area, frosted glass nav highlights, white accent bars
- `AuthPage.tsx` — login/signup with shield logo and red CTA
- `ContentCard.tsx` — glass card surfaces, brand-aware hover states

**Where it doesn't apply:**
- Admin pages (`/admin/*`) — neutral palette for clarity

### Law 2: Progressive Disclosure

Show only what's needed at each stage. New users see simple flows; power users unlock complexity.

**Examples:**
- Referral page — shows invite link first, stats unlock once referrals exist
- Feed cards — truncate long content with "Show more", hide metadata behind hover/click
- Course viewer — shows current lesson, hides locked future lessons behind release mode indicators

### Law 3: Cards as Universal Containers

All content types share the same card shell. Type-specific rendering happens inside the card body, not the card frame.

**Implementation:**
- `ContentCard.tsx` — single component renders all card types (post, lesson, event, product, live_stream, poll, recording)
- Card header (author, timestamp, topic badge) and footer (like, comment, share, bookmark) are type-agnostic
- Type-specific content (event date/location, product price, poll options) renders in the card body via type switch
- `GatedCardOverlay.tsx` — replaces card body with lock state when content is gated

### Law 4: Two-Shell Layout

Each auth tier gets its own shell component:

| Shell | Route prefix | Navigation | Purpose |
|-------|-------------|------------|---------|
| `AppShell` | `/app/*` | Desktop sidebar + mobile bottom tabs | Community member experience |
| `AdminShell` | `/admin/*` | Dashboard, Members, Content, Courses, Billing, Streaming, etc. | Community management |

#### AppShell — Desktop Sidebar
- **Width**: 240px expanded / 68px collapsed (icon rail)
- **Sections**: Primary (Home, Messages), Explore (Map, Directory), Learn (Courses), More (Membership, Live, Referrals)
- **Active state**: White left accent bar (3px) + `bg-white/10` frosted glass background + semibold white text
- **Section labels**: 10px uppercase tracking-wide, 40% opacity foreground
- **User area**: Avatar + name + email at bottom with dropdown menu (Profile, Settings, Admin Portal, Log out)
- **Collapse toggle**: Bottom button with chevron icon, persists layout via `SidebarContext`

#### AppShell — Mobile Bottom Tab Bar
- **5 persistent tabs**: Home, Messages, Map, Courses, More
- **Height**: 64px + `env(safe-area-inset-bottom)` padding for modern devices
- **Active state**: Foreground color icon (2.5px stroke) + semibold label (no color tint — iOS-style)
- **"More" tab**: Opens animated bottom sheet overlay with remaining nav items + Profile, Settings, Admin Portal, Log out
- **Mobile header**: 56px sticky bar with shield icon + page title (via `getPageTitle()`) + notification bell — Apple frosted glass treatment
- **Frosted glass**: `backdrop-blur-2xl backdrop-saturate-[1.8] bg-background/60` — always active, intensifies on scroll with thin `border-white/[0.08]`

#### Full-Width Content Routes
Routes in `FULL_WIDTH_ROUTES` array bypass the standard `max-w-5xl` content constraint:
- `/app/map` — full viewport map
- `/app/messages` — full-width conversation split view
- `/app/members` — full-width directory grid
- `/app/stream` — full-width live stream embed

Standard pages use: `max-w-5xl mx-auto p-4 md:p-8 lg:p-10 pb-24 md:pb-8` (pb-24 accounts for mobile bottom bar).

### Law 5: Pervasive Glass — Apple-Level Frosting

All chrome surfaces use Apple-inspired glassmorphism — translucent backgrounds with high backdrop blur and subtle white borders.

**Implementation:**
- `AppShell.tsx` — mobile header, bottom tab bar, and "More" sheet all use `backdrop-blur-2xl backdrop-saturate-[1.8]`
- Mobile header: always frosted, intensifies on scroll with border and shadow
- Bottom tab bar: `bg-background/60` with `border-white/[0.08]` separator
- "More" sheet: `bg-background/70` with `border-white/[0.1]` — visible blur-through
- Feed cards: `backdrop-blur-xl` with translucent `bg-card` and thin `border-white/[0.08]`

### Law 6: Minimal Chrome, Maximum Content

The UI minimizes decorative elements. Borders are thin or absent. Spacing does the work of separation. Icons are small (14–16px) and muted.

**Patterns:**
- Cards use `shadow-sm` not heavy borders
- Section headers are `text-sm font-semibold` not large/bold
- Stat grids use compact `p-4` cards, not sprawling dashboard widgets
- Action buttons use `variant="ghost"` or `variant="outline"` except for primary CTAs
- Tab bars use `bg-accent` pill containers, not underlined tabs
- Status badges use soft color backgrounds (`bg-green-100 text-green-700`) not loud fills

## Component Library

Built on **shadcn/ui** (Radix primitives + Tailwind CSS):

| Component | Source | Usage |
|-----------|--------|-------|
| `Button` | shadcn | All interactive actions, multiple variants |
| `Card` / `CardContent` | shadcn | Content containers, stat cards, form sections |
| `Input` | shadcn | Form fields, search bars |
| `Badge` | shadcn | Status indicators, role tags, type labels |
| `Avatar` / `AvatarFallback` | shadcn | User avatars with initial fallback |
| `Tabs` | Custom pill tabs | Section switching |
| `Dialog` / `Sheet` | shadcn | Modals and slide-out panels |
| `DropdownMenu` | shadcn | Context menus, notification dropdown |

### Custom Components

| Component | File | Purpose |
|-----------|------|---------|
| `ContentCard` | `components/unified/ContentCard.tsx` | Universal feed card renderer |
| `GatedCardOverlay` | `components/unified/GatedCardOverlay.tsx` | Lock overlay for gated content |
| `RoleBadges` | `components/unified/RoleBadges.tsx` | Colored role badge pills |
| `NotificationDropdown` | `components/app/NotificationDropdown.tsx` | Bell icon with unread badge + dropdown |

## Color System

### Light Mode
| Token | HSL | Purpose |
|-------|-----|---------|
| `--background` | 210 11% 96% | Cool slate page background |
| `--foreground` | 220 14% 10% | Near-black text |
| `--primary` | 0 85% 50% | LNS brand red accent |
| `--card` | 0 0% 100% / 0.72 | Translucent white glass card surfaces |
| `--sidebar` | 220 16% 8% | Dark sidebar (always dark) |

### Dark Mode
| Token | HSL | Purpose |
|-------|-----|---------|
| `--background` | 220 16% 7% | Near-black page background |
| `--foreground` | 210 15% 92% | Light text |
| `--primary` | 0 85% 50% | LNS brand red accent (same) |
| `--card` | 220 14% 10% / 0.6 | Translucent dark glass card surfaces |
| `--sidebar` | 220 18% 5% | Darkest sidebar |

### Status Colors (consistent across both tiers)

| Status | Background | Text |
|--------|-----------|------|
| active, approved, completed, earned | `bg-green-100` | `text-green-700` |
| pending, processing, partial | `bg-yellow-100` | `text-yellow-700` |
| suspended, attention_needed | `bg-orange-100` | `text-orange-700` |
| rejected, banned, failed, disabled | `bg-red-100` | `text-red-700` |
| paid, complete | `bg-blue-100` | `text-blue-700` |
| Default/unknown | `bg-gray-100` | `text-gray-600` |

## Responsive Strategy

- **Mobile-first**: Components stack vertically on small screens
- **Breakpoints**: `sm` (640px), `md` (768px), `lg` (1024px) — standard Tailwind
- **Navigation**: Desktop sidebar (240px/68px) on `md+`; bottom tab bar on mobile
- **Content width**: Full-width for map/messages/members/stream; `max-w-5xl` for all others
- **Grids**: `grid-cols-2 sm:grid-cols-4` for stat cards, single column on mobile
- **Messages**: Full-width conversation list on mobile, split view on desktop

## Loading States

- **Page-level**: `Loader2` spinner (lucide) centered in the content area via `<Suspense>` inside each shell
- **Button-level**: `Loader2` spinner inline before button text, button disabled during mutation
- **List-level**: Spinner below existing content for "load more" pagination
- **Suspense placement**: Wraps only the `<Switch>` inside each shell, never the shell itself

## Error Handling

- **Mutation errors**: Red text below the action button showing `error.message`
- **Empty states**: Descriptive text with context (e.g., "No courses created yet")
- **Network errors**: Handled by React Query with automatic retry (3 attempts)
- **No global error boundary** — errors are handled per-component

## Admin Page Patterns

### Dashboard page
```
<div className="max-w-6xl space-y-6">
  <header>  Title + description       </header>
  <grid>    Stat cards (2x2 or 1x4)   </grid>
  <Card>    Activity list / chart      </Card>
</div>
```

### Settings page
```
<div className="max-w-4xl space-y-6">
  <header>  Title + description  </header>
  <tab-bar> Section tabs         </tab-bar>
  <Card>    Form content         </Card>
</div>
```

### List/management page
```
<div className="max-w-6xl space-y-6">
  <header>  Title + actions (Add button)  </header>
  <filters> Search + filter controls      </filters>
  <Card>    Data table / list             </Card>
</div>
```

## Media Rendering

Feed media uses adaptive rendering instead of a fixed 16:9 box. The `AdaptiveMedia` component (`components/feed/AdaptiveMedia.tsx`) handles all media display.

### Three Rendering Modes

| Mode | Condition | Behavior |
|------|-----------|----------|
| **Landscape / Square** | aspect ratio ≥ 0.9 | Renders at natural aspect ratio, capped at 70vh |
| **Portrait (Desktop)** | aspect ratio < 0.9, viewport ≥ 768px | Centered media (max 60% width) over a color-sampled gradient background with dark overlay and blur |
| **Portrait (Mobile)** | aspect ratio < 0.9, viewport < 768px | Clamped to 4:5 max portrait ratio |

### Clamping Rules
- **Mobile landscape**: max 16:9 (wider content fills width)
- **Mobile portrait**: max 4:5 (tall content doesn't dominate the feed)
- **Desktop**: preserves original aspect ratio
- **All media**: capped at `max-height: 70vh` so no single post dominates the viewport
- **Fallback**: posts without stored aspect ratio metadata default to 16:9 until the media loads and the client detects the actual ratio

### Color Extraction
For vertical content on desktop, dominant colors are extracted using a 16×16 offscreen canvas sample of the image/video first frame. Two color zones (edge vs center) produce a gradient background. A dark overlay (`rgba(0,0,0,0.3)`) with `backdrop-filter: blur(20px)` creates the frosted sidebar effect. Falls back to a dark gradient (`#1a1a2e` → `#16213e`) if extraction fails. Media elements use `crossOrigin="anonymous"` to enable canvas reads.

### Custom Video Controls
Native browser controls are replaced with a custom overlay:
- **Play/pause** toggle (center overlay + bottom bar button)
- **Progress/scrub bar** with hover dot indicator
- **Current time / duration** display
- **10-second skip-forward** button
- **Fullscreen** toggle
- **Download** button — only visible when the current user is the post author
- Native context menu is disabled on video elements to prevent download via right-click
- Controls auto-hide after 3 seconds of inactivity during playback

### Video Playback Coordination
- **Single-active**: a module-level ref tracks the currently playing video; starting a new video pauses the previous one
- **Scroll-out auto-pause**: IntersectionObserver (50% threshold) pauses videos that leave the viewport
- **No auto-play on scroll-in**: users must explicitly tap/click to resume playback

### Aspect Ratio Metadata
When uploading media in `CreatePostForm`, file dimensions are read client-side before upload (via `Image.onload` for images, `video.onloadedmetadata` for videos). The resulting `mediaAspectRatios` array is stored in the card metadata alongside `mediaTypes`. `ContentCard` reads this to reserve space before media loads, preventing layout shift.
