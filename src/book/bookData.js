/**
 * @fileoverview Declarative book page definitions.
 *
 * Each entry represents one physical page (1-indexed via `pageNumber`).
 * Future interactive features—such as audio cue buttons, finger-scrubbing
 * reveal canvases, stylus handwriting inputs, or musical pitch gates—can be
 * attached cleanly to individual page entries or mounted via `FlipBook`
 * lifecycle hooks (`onPageEnter`, `onPageLeave`).
 */

/**
 * @typedef {Object} BookPageDef
 * @property {string} id - Unique stable identifier for the page.
 * @property {number} pageNumber - 1-based physical page number.
 * @property {'cover' | 'blank' | 'endleaf'} kind - Visual paper treatment.
 * @property {string} [title] - Optional title displayed on cover/special pages.
 * @property {string} [subtitle] - Optional understated caption.
 * @property {boolean} [locked] - Reserved for future pitch/puzzle gating.
 */

/**
 * Generates the default 12-page blank volume.
 * @param {number} [count=12]
 * @returns {BookPageDef[]}
 */
export function createBookPages(count = 12) {
  const pages = [];

  for (let i = 1; i <= count; i++) {
    if (i === 1) {
      pages.push({
        id: 'page-1',
        pageNumber: 1,
        kind: 'cover',
        title: 'Volume I',
        subtitle: 'Twelve Blank Leaves',
        locked: false,
      });
    } else if (i === count) {
      pages.push({
        id: `page-${i}`,
        pageNumber: i,
        kind: 'endleaf',
        locked: false,
      });
    } else {
      pages.push({
        id: `page-${i}`,
        pageNumber: i,
        kind: 'blank',
        locked: false,
      });
    }
  }

  return pages;
}
