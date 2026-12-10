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
