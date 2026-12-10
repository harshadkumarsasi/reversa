# Reversa web design system

One stylesheet (`web/src/app/globals.css`), one set of tokens (`:root`). Components use tokens only.

- **Spacing:** 4px base (`--sp-1` 4, 2 8, 3 12, 4 16, 5 24, 6 32, 7 48, 8 72).
- **Type scale:** 12, 14, 16 (body), 18, 22, 28, 36, 48 px (`--fs-xs` to `--fs-4xl`). Inter for text, Inter Tight for headings, JetBrains Mono for hashes.
- **Color:** one brand green, a neutral grey ramp, and four status colors (good, warn, bad, info), each with a tinted background.
- **Mobile first:** 16px gutters, 44px minimum touch targets, no horizontal scroll down to 375px.
- **States:** skeleton loaders (`.skeleton`), empty and error cards (`.empty`, `.notice`), toasts for every transaction step (`Toast.tsx`), an error boundary (`app/error.tsx`).
- **Motion:** short, and switched off with `prefers-reduced-motion`.

## Contrast (WCAG 2.x, minimum 4.5:1 for text)

Measured from the token values:

| Pair | Ratio |
|---|---:|
| text on surface / on page background | 18.1 / 16.7 |
| secondary text on surface | 11.4 |
| muted text on surface / page background | 6.3 / 5.8 |
| faint text on surface / page background | 4.9 / 4.6 |
| brand text on surface | 6.4 |
| white on brand button (rest / hover) | 6.4 / 8.4 |
| good, warn, bad, info text on their tinted backgrounds | 5.3 / 6.2 / 5.7 / 5.9 |
| toast text on toast background | 13.0 |
| focus ring on surface (non-text, needs 3:1) | 4.5 |

## Dark theme

Light and dark are two sets of the same tokens in `web/src/app/globals.css`. The theme follows the visitor's system setting until they press the sun/moon button in the top bar; that choice is saved in `localStorage` (inside try/catch, so the site works with storage blocked) and a small inline script sets it before first paint, so there is no flash.

Dark is designed, not inverted: three layers of surface (page, card, raised), softer borders, an inset colour for form fields, and a slightly desaturated green accent (`#23a18a` fills, `#5ccfb5` for accent text). Status colours keep their meaning in both themes: green (held, approved, blocked), amber (ready to release, escalated), blue (refunded), red (denied), grey (settled).

`web/src/lib/tokens.test.ts` reads the stylesheet and fails if: dark misses a colour light has; the "system dark, nothing chosen" fallback differs from the dark block; any listed text pair drops below 4.5:1 in either theme; the focus ring drops below 3:1; the four status colours blur together; or a colour literal appears outside the token blocks (components use `var(--token)` only).

Dark contrast, measured from the tokens (all at least 4.5:1):

| Pair | Ratio |
|---|---:|
| text on card / page / raised | 15.3 / 16.6 / 13.7 |
| muted text on card / page | 7.6 / 8.2 |
| faint text on card | 6.0 |
| accent text on card | 9.4 |
| button text on accent | 5.3 |
| green / amber / red / blue text on their tinted backgrounds | 8.9 / 8.9 / 7.8 / 7.8 |
| toast text on toast | 12.0 |
