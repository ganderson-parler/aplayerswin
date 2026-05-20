# UI Design Rationale - The Data Case

This document outlines the research-backed design principles that guide all UI decisions at Parler. These are mandatory guidelines for designers working on the platform.

---

## The Foundational Principle: Gravity

**Every interaction creates gravity (attraction) or repulsion.**

Gravity is the invisible force that draws users deeper into the platform, keeps them engaged, and inspires them to return. It's not a feature—it's a truth that governs every decision we make.

In every transaction, function, or flow, we are either:
- **Creating gravity** → Users feel pulled in, satisfied, wanting more
- **Creating repulsion** → Users feel friction, confusion, or the urge to leave

The 6 laws below exist to maximize gravity at every touchpoint.

**Gravity Signals (Attraction):**
- Session time increases
- User completes the intended action
- User returns unprompted
- User invites others

**Repulsion Signals:**
- User abandons mid-flow
- Session ends immediately after interaction
- User doesn't return
- Negative feedback or support requests

**The Question to Ask:**
Before designing any feature, flow, or interaction, ask: *"Does this create gravity or repulsion?"*

If the answer isn't clearly gravity, redesign it.

---

## Law 1. Cognitive Load Reduction

Research consistently shows users can hold 4±1 items in working memory (Miller's Law, updated by Cowan). The monochromatic palette with single accent colors per intent reduces visual parsing. Users aren't deciding "what does this color mean?" - they're acting. Nielsen Norman Group data shows simplified color systems reduce task completion time by 15-20%.

**Key Research:**
- Miller's Law (updated by Cowan): 4±1 items in working memory
- Nielsen Norman Group: 15-20% task time reduction with simplified colors

**Application:**
- Monochromatic base themes (deep black / warm cream)
- Single accent color per intent (Pulse=Red, Digest=Blue, etc.)
- No competing color hierarchies

---

## Law 2. Content-to-Chrome Ratio

Traditional social platforms run 60-70% content / 30-40% chrome (navigation, buttons, ads). Our "Invisible UI" targets 85%+ content visibility. Studies from Google's HEART framework show direct correlation between content density and engagement duration. More content visible = longer sessions = more creator exposure.

**Key Research:**
- Google HEART Framework: Content density correlates with engagement duration
- Industry benchmarks: Traditional platforms average 60-70% content visibility

**Application:**
- Target 85%+ content visibility
- Minimize persistent UI elements
- Use gesture-based and contextual navigation

---

## Law 3. Fitt's Law on Touch Targets

The floating command button and gesture-based navigation aren't aesthetic choices. Fitt's Law: time to reach a target is logarithmic to distance and inversely proportional to size. Fixed-position, thumb-reachable controls on mobile reduce interaction time by ~40% vs. top-nav patterns. This matters when users scroll hundreds of posts per session.

**Key Research:**
- Fitt's Law: T = a + b × log₂(D/W + 1)
- Mobile UX studies: ~40% reduction in interaction time with fixed-position controls

**Application:**
- Floating command buttons in thumb-reachable zones
- Large touch targets (minimum 44×44px)
- Avoid top-nav patterns that require reach

---

## Law 4. Contextual Navigation & Content Focus

Based on Aesthetic-Usability Effect (Kurosu & Kashimura, 1995): Users perceive cleaner interfaces as more usable and trustworthy. Ties into Law 2 (Content-to-Chrome): Hidden nav = more screen for actual data (analytics, earnings, stats). Uses Recognition over Recall (Nielsen): When opened, all navigation options are visible at once for instant recognition - users don't need to remember where features are.

**Key Research:**
- Aesthetic-Usability Effect (Kurosu & Kashimura, 1995): Clean = perceived usable
- Recognition over Recall (Nielsen's Heuristic #6): Visible options reduce memory load

**Application:**
- Hide navigation by default (floating dropdown pattern)
- Show all options when accessed (9 items visible at once)
- Maximize screen space for actual content/data

---

## Law 5. Glass-Effect & Depth Hierarchy

Backdrop blur creates z-axis separation without hard borders. Eye-tracking studies show blurred backgrounds reduce fixation scatter by 30% - users focus on the foreground content, not the edges. This is critical for creator content where their media should dominate, not our frame.

**Key Research:**
- Eye-tracking studies: 30% reduction in fixation scatter with blurred backgrounds
- Depth perception: z-axis separation guides attention hierarchy

**Application:**
- Use `backdrop-blur` for overlays and modals
- Avoid hard borders between content regions
- Creator media should dominate, UI should recede
- **Scroll-based frosting**: Sticky navs transition from solid to frosted on scroll

### Scroll-Based Frosting Pattern (iOS Polish)

Sticky navigation elements should gain frosted glass effect when content scrolls beneath them. This provides visual feedback that content is "behind" the nav while maintaining legibility.

**Implementation:**
```tsx
const [isScrolled, setIsScrolled] = useState(false);

useEffect(() => {
  const handleScroll = () => setIsScrolled(window.scrollY > 10);
  window.addEventListener('scroll', handleScroll, { passive: true });
  return () => window.removeEventListener('scroll', handleScroll);
}, []);

// In JSX:
<nav className={`sticky top-16 z-40 border-b transition-all duration-200 ${
  isScrolled 
    ? 'bg-[var(--background)]/80 backdrop-blur-xl' 
    : 'bg-[var(--background)]'
}`}>
```

**Why this works:**
- **Passive listener**: `{ passive: true }` prevents scroll jank
- **10px threshold**: Avoids flicker at top of page
- **200ms transition**: Matches Law 6 timing for perceived smoothness
- **80% opacity + blur**: Content visible beneath, nav stays legible

---

## Law 6. Animation Timing (200ms Rule)

All transitions use 150-250ms easing. Below 100ms feels instant but jarring. Above 300ms feels sluggish. The 200ms sweet spot (backed by Google Material Design research and Apple HIG) gives users perceived smoothness without waiting. This compounds across thousands of micro-interactions per session.

**Key Research:**
- Google Material Design: 200ms optimal transition timing
- Apple Human Interface Guidelines: 150-250ms range for perceived smoothness
- Perception studies: <100ms = jarring, >300ms = sluggish

**Application:**
- Default all transitions to 200ms
- Use 150ms for micro-interactions (button states)
- Use 250ms for larger transitions (modals, page changes)
- Always use easing curves, never linear

---

## Quick Reference Table

| Principle | Rule | Why |
|-----------|------|-----|
| **Cognitive Load** | Monochromatic + single accent per intent | 4±1 working memory; 15-20% faster task completion |
| **Content-to-Chrome** | Target 85%+ content visibility | Higher density = longer sessions = more creator exposure |
| **Fitt's Law** | Thumb-reachable, floating controls | ~40% faster interaction vs top-nav |
| **Contextual Navigation** | Hide nav by default; show all on demand | Aesthetic-Usability Effect; Recognition over Recall |
| **Depth Hierarchy** | Backdrop blur, no hard borders | 30% less fixation scatter |
| **Animation Timing** | 150-250ms (200ms sweet spot) | <100ms jarring; >300ms sluggish |

---

## Mandatory Compliance

All new features and UI changes must be reviewed against these 6 principles before implementation. When in doubt, prioritize:

1. Content visibility over UI embellishment
2. Thumb-reachable controls over conventional placement
3. Clean aesthetics over feature density
4. Smooth transitions over instant snaps

---

## Implementation Guide: Light & Dark Mode

All components must work correctly in both light and dark themes. Follow these patterns to ensure consistency:

### Background Patterns

| Element Type | Pattern | Example |
|-------------|---------|---------|
| **Page backgrounds** | CSS variable | `bg-[var(--background)]` |
| **Modals & Dialogs** | Explicit solid colors | `bg-white dark:bg-[#1a1a1a]` |
| **Dropdowns & Popovers** | Explicit solid colors | `bg-white dark:bg-[#1a1a1a]` |
| **Toast notifications** | Explicit solid colors | `bg-white dark:bg-[#1a1a1a]` |
| **Frosted glass overlays** | Variable with opacity + blur | `bg-[var(--background)]/80 backdrop-blur-xl` |
| **Modal backdrops** | Dark overlay | `bg-black/60 backdrop-blur-sm` |

### Text & Border Patterns

| Element Type | Pattern | Example |
|-------------|---------|---------|
| **Primary text** | CSS variable | `text-[var(--foreground)]` |
| **Secondary text** | CSS variable | `text-[var(--foreground-secondary)]` |
| **Muted text** | CSS variable | `text-[var(--foreground-muted)]` |
| **Borders** | CSS variable | `border-[var(--border)]` |
| **Muted backgrounds** | CSS variable | `bg-[var(--muted)]` |

### Why Explicit Colors for Elevated Surfaces?

CSS variables like `var(--background)` work great for page backgrounds, but they can cause visibility issues on elevated surfaces (modals, dropdowns, toasts) due to:

1. **Opacity inheritance**: When using `bg-[var(--background)]/80`, the semi-transparency can make content hard to read
2. **Contrast issues**: CSS variable values may not provide enough contrast when layered over blurred content
3. **Consistency**: Explicit colors ensure modals always look the same regardless of underlying content

### Quick Reference

```jsx
// Page background - use CSS variable
<div className="bg-[var(--background)]">

// Modal - use explicit solid colors
<div className="bg-white dark:bg-[#1a1a1a]">

// Dropdown - use explicit solid colors  
<div className="bg-white dark:bg-[#1a1a1a] border border-[var(--border)]">

// Toast notification - use explicit solid colors
<div className="bg-white dark:bg-[#1a1a1a] border border-[var(--border)] shadow-2xl">

// Frosted header/mini player - use variable with blur
<div className="bg-[var(--background)]/80 backdrop-blur-xl">

// Modal backdrop - always dark
<div className="bg-black/60 backdrop-blur-sm">
```

### Checklist for New Components

Before completing any new UI component:

- [ ] Test in light mode - verify all text is readable
- [ ] Test in dark mode - verify all text is readable
- [ ] Modals use `bg-white dark:bg-[#1a1a1a]`
- [ ] Dropdowns use `bg-white dark:bg-[#1a1a1a]`
- [ ] Toasts use `bg-white dark:bg-[#1a1a1a]`
- [ ] Borders use `border-[var(--border)]`
- [ ] Text uses appropriate CSS variables

---

## Dashboard Header Patterns

Parler uses two distinct dashboard contexts, each with their own header icon configuration. This separation reflects the different user intents in each context.

### Content Dashboard (Consumer Feed)

**Context**: Users browsing and consuming content (Pulse, Digest, Discover, etc.)

**Header Icons** (left to right):
| Icon | Component | Purpose |
|------|-----------|---------|
| Parler Logo (Full) | `ParlerLogo` with text | Home navigation, brand presence |
| Search | `Search` | Content and user discovery |
| Theme Toggle | `Sun` / `Moon` | Light/dark mode switch |
| Notifications | `Bell` | Activity alerts |
| Profile | `User` + "Profile" | Navigate to user profile |

**File**: `client/src/pages/PulseView.tsx` (and other feed views)

### Creator Studio Dashboard

**Context**: Creators managing their content, monetization, and settings

**Header Icons** (left to right):
| Icon | Component | Purpose |
|------|-----------|---------|
| Parler Logo (Icon only) | `ParlerLogo` (36x36 P icon) | Home navigation |
| Theme Toggle | `Sun` / `Moon` | Light/dark mode switch |
| Invite | `UserPlus` | Copy invite link for viral referrals |
| Saved | `Bookmark` | Access saved posts/bookmarks |
| Notifications | `Bell` | Activity alerts |
| Studio (Active) | `User` + "Studio" | Current context indicator (coral) |

**Files**: `client/src/pages/CreatorStudio.tsx`, `client/src/pages/SavedView.tsx`

### Key Differences

| Aspect | Content Dashboard | Creator Studio |
|--------|------------------|----------------|
| Logo | Full logo with "Parler" text | Icon-only P mark |
| Search | Visible in header | Not in header (search within sections) |
| Invite Button | Not present | Present (viral growth focus) |
| Bookmark Button | Not present | Present (creator's saved content) |
| Action Button | "Profile" (secondary) | "Studio" (coral, active state) |

### Design Rationale

1. **Content Dashboard**: Optimized for content discovery - search is prominent, profile is de-emphasized
2. **Creator Studio**: Optimized for creator workflows - invite/viral tools are prominent, saved content is accessible for reference/inspiration

### Active State Highlighting

When on a specific page (e.g., /saved), the corresponding icon should show an active state:
- Background: `bg-[var(--background-secondary)]`
- Icon color: Intent-specific (e.g., `text-[var(--intent-digest)]` for bookmarks)
