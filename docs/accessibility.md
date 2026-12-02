# Web accessibility

P3-D reviewed the source for sign-in, workspace navigation, the dashboard, the
booking pipeline and prospects, campaign creation and pitch editing, approvals,
tasks, the press kit, and the booking agent and notification settings. The review
covered landmarks, heading order, labels and accessible names, tables,
keyboard operation, focus, announcements, color contrast, meaningful link text,
and image alternatives. Status and risk badges in these flows already include
text. The dashboard already has a page heading, section headings, and alerts
for unavailable data. The press kit preview has text and media links.
[WCAG 2.2](https://www.w3.org/TR/WCAG22/)

## Changes

- The skip link focuses the workspace main landmark after both navigation
  entry points. Sign-in and its recovery screens have a main landmark.
- Mobile navigation and the activity drawer use modal HTML dialogs with names
  and close controls. The browser handles modal focus containment, Escape, and
  focus return. Back in the mobile drawer returns focus to the cluster button.
  [HTML dialog element](https://html.spec.whatwg.org/multipage/interactive-elements.html#the-dialog-element)
- The booking agent uses labeled tabs and panels. Left and Right move focus
  with wrapping, Home and End jump to the first and last tabs, and Enter or
  Space opens the focused view at its existing URL. [ARIA tabs pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)
- Task, activity, and notification tables have captions and scoped headers.
  Notification channel checkboxes name their channel and category. Campaign
  delivery and approval reference fields expose their help as descriptions.
  Search results, task and campaign creation, and settings feedback have live
  announcements. Press kit links have descriptive accessible names.
- Shared controls use a visible keyboard outline and a higher-contrast border.
  The contrast test checks 4.5:1 for body text and 3:1 for control boundaries
  and focus outlines. It includes a conservative background made by stacking
  the canvas gradients and accent tint at their maximum token opacity.

## Regression checks

From the repository root, run the focused Node tests after changing shell
markup, tab and dialog behavior, forms, or CSS color tokens.

```bash
node --test apps/web/test/{a11y-chrome,a11y-forms,app-nav,booking-agent-page}.test.mjs
```

## Verification gaps

Source and server-rendered tests cover markup, handler logic, and token pairs.
Browser and assistive-technology testing is still needed for focus return after
navigation or resize, live announcements, focus obscured by the sticky desktop
command panel, narrow table scrolling, and the browser's print/PDF output.
Reflow, zoom, forced colors, target spacing, and page-specific color overlays
need manual review. This pass covers the named flows and leaves full WCAG 2.2 AA
conformance unverified.
