# Interactive Animated Book

A lightweight, mobile-first 3D animated book reader built with **pure Vanilla JavaScript and CSS** for the page-turn physics and rendering, wrapped in a minimal responsive shell ready for static hosting (including GitHub Pages).

## Architecture

- **`src/book/FlipBook.js`** — Zero-dependency ES module implementing the page-turn engine:
  - 1:1 touch/pointer drag scrubbing with velocity-aware momentum settlement (`requestAnimationFrame`).
  - Tap-edge turning, keyboard arrows (`ArrowLeft` / `ArrowRight`), and a smooth range scrubber.
  - Responsive **Single-Page Mode** (mobile portrait) and **2-Page Spread Mode** (wide landscape/desktop).
  - Persistent per-page DOM nodes (`getPageElement(pageNumber)`) so future interactive components retain state across page turns.
  - Automatic pointer isolation (`[data-no-flip]`, `[data-interactive]`, buttons, inputs) and `setNavigationLocked(locked)` for puzzle/audio gates.
- **`src/book/flipbook.css`** — Pure CSS paper grain, spine creases, dynamic cast shadows, and curl sheen layers using compositor-only `transform` and `opacity` properties, plus `prefers-reduced-motion` support.
- **`src/book/bookData.js`** — Declarative 12-page definition factory (`createBookPages(12)`).

## Extending with Future Interactive Modules

1. **Audio Buttons**: Render `<button data-no-flip>` inside `getPageElement(n)` or via `renderPageContent` — clicks will trigger audio without triggering a page turn.
2. **Finger-Scrubbing Reveal / Stylus Input**: Attach a `<canvas data-no-flip>` inside the page body; pointer drags on the canvas are automatically isolated from page-turn gestures.
3. **Musical Note / Puzzle Gating**: Call `book.setNavigationLocked(true)` on entering a gated page, then `book.setNavigationLocked(false)` when your pitch detector unlocks the clue.

## Static Deployment (GitHub Pages)

`vite.config.ts` is configured with `base: './'` so relative asset paths resolve cleanly on subpath hosts like `https://<username>.github.io/<repo>/`.

```bash
npm run build
```

Deploy the generated `dist/` directory to GitHub Pages or any static file server.
