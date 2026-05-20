# UI Design Rationale — Communitas AI (Single App)

## Design Philosophy

Communitas AI is a single-community platform — the UI should reflect the community's brand while maintaining clean, modern design principles. Unlike the multi-tenant version, branding is hardcoded in the app config rather than dynamically resolved per tenant.

## The 6 Design Laws

### Law 1: Your Brand, Everywhere

The community's brand identity (colors, logo, font) is configured once in app settings and applied consistently across the member-facing experience. Admin pages use a neutral palette.

**Implementation:**
- `AppSettings` provides branding config (primary color, gradient, logo URL, font family)
- CSS custom properties (`--brand-primary`, `--brand-gradient`) are set at the root level
- The admin tier uses a fixed neutral palette to maintain separation

**Where branding applies:**
- `AppShell.tsx` — header gradient, nav highlights, avatar ring color
- `AuthPage.tsx` — login/signup card uses brand logo and primary color
- `ContentCard.tsx` — action buttons use brand-aware hover states

**Where it doesn't apply:**
- Admin pages (`/admin/*`) — neutral palette for clarity

### Law 2: Progressive Disclosure

Show only what's needed at each stage. New users see simple flows; power users unlock complexity.

**Examples:**
- Referral page — shows invite link first → stats unlock once referrals exist
- Feed cards — truncate long content with "Show more", hide metadata behind hover/click
- Course viewer — shows current lesson, hides locked future lessons behind release mode indicators

### Law 3: Cards as Universal Containers

All content types share the same card shell. Type-specific rendering happens inside the card body, not the card frame.

**Implementation:**
- `ContentCard.tsx` — single component renders all card types (post, lesson, event, product, live_stream, poll, recording)
- Card header (author, timestamp, topic badge) and footer (like, comment, share, bookmark) are type-agnostic
- Type-specific content (event date/location, product price, poll options) renders in the card body via type switch
- `GatedCardOverlay.tsx` — replaces card body with lock state when content is gated, preserving the card shell

### Law 4: Two-Shell Layout

Each auth tier gets its own shell component that provides navigation, user controls, and layout:

| Shell | Route prefix | Navigation | Purpose |
|-------|-------------|------------|---------|
| `AppShell` | `/app/*` | Home, Members, Messages, Courses, Referrals, Settings | Community member experience |
| `AdminShell` | `/admin/*` | Dashboard, Members, Content, Courses, Billing, Streaming, Agents, Integrations, Email, Referrals, Settings | Community management |

Each shell provides:
- Sidebar/top navigation with active state highlighting
- User avatar + logout control
- Theme toggle (light/dark)
- Responsive collapse on mobile

### Law 5: Scroll-Based Frosting

Headers gain a frosted glass effect on scroll to maintain context without blocking content.

**Implementation:**
- `AppShell.tsx` — `useEffect` listens to `scroll` event (passive), sets `isScrolled` state at 10px threshold
- When scrolled: `backdrop-blur-md bg-background/80` classes activate on the header
- When at top: header is fully transparent, blending with the page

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
| `RoleBadges` | `components/unified/RoleBadges.tsx` | User role badge display |
| `NotificationDropdown` | `components/app/NotificationDropdown.tsx` | Bell icon with unread badge + dropdown |

## Color System

### Neutral palette (admin tier)

Uses shadcn defaults via CSS custom properties:
- `--background` / `--foreground` — page background and text
- `--muted` / `--muted-foreground` — secondary text and backgrounds
- `--accent` — interactive element backgrounds
- `--border` — dividers and card borders
- `--destructive` — error states and delete actions

### Brand palette (app tier)

Configured in `app_settings`:
- `primaryColor` — brand primary, used for CTA buttons, nav highlights, avatar rings
- `gradientStart` / `gradientEnd` — header gradient
- `fontFamily` — body font override

### Status colors (consistent across both tiers)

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
- **Navigation**: Sidebar collapses to hamburger on mobile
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
