/**
 * @fileoverview Pure Vanilla JavaScript 3D FlipBook Engine.
 *
 * Designed for maximum smoothness and stability across modern mobile browsers
 * (iOS Safari, Android Chrome, WebViews) and desktop browsers, with zero
 * external runtime dependencies.
 *
 * Key Capabilities:
 * - 1:1 finger-drag scrubbing with velocity-aware momentum release
 * - Tap-edge navigation, keyboard arrows, and programmatic jump/step API
 * - Automatic or explicit switching between Single-Page (mobile) & 2-Page Spread
 * - Preserves live DOM nodes per page so future interactive elements (audio
 *   players, finger-scrub canvases, stylus inputs) retain state across turns
 * - Pointer isolation via `[data-no-flip]` and navigation locking for puzzle gates
 */

/**
 * Evaluates a 1D cubic-bezier easing curve at normalized time `t` in [0, 1].
 * Used to drive compositor-only 3D transforms in `requestAnimationFrame`.
 *
 * @param {number} p1x
 * @param {number} p1y
 * @param {number} p2x
 * @param {number} p2y
 * @returns {(t: number) => number}
 */
function createCubicBezier(p1x, p1y, p2x, p2y) {
  const cx = 3 * p1x;
  const bx = 3 * (p2x - p1x) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * p1y;
  const by = 3 * (p2y - p1y) - cy;
  const ay = 1 - cy - by;

  const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
  const sampleDX = (t) => (3 * ax * t + 2 * bx) * t + cx;
  const sampleY = (t) => ((ay * t + by) * t + cy) * t;

  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 6; i++) {
      const err = sampleX(t) - x;
      if (Math.abs(err) < 1e-4) break;
      const d = sampleDX(t);
      if (Math.abs(d) < 1e-5) break;
      t -= err / d;
    }
    return Math.max(0, Math.min(1, sampleY(t)));
  };
}

const EASE_TAP_TURN = createCubicBezier(0.24, 0.88, 0.32, 1);
const EASE_DRAG_SETTLE = createCubicBezier(0.18, 0.96, 0.32, 1);

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

/**
 * Clips a convex 2D polygon against the half-plane defined by:
 *   (P - M) · n >= 0  (if keepPositive === true)
 *   (P - M) · n <= 0  (if keepPositive === false)
 *
 * @param {[number, number][]} poly
 * @param {number} mx
 * @param {number} my
 * @param {number} nx
 * @param {number} ny
 * @param {boolean} keepPositive
 * @returns {[number, number][]}
 */
function clipPolygonByHalfPlane(poly, mx, my, nx, ny, keepPositive) {
  if (!poly.length) return [];
  const out = [];
  const dist = (p) => {
    const d = (p[0] - mx) * nx + (p[1] - my) * ny;
    return keepPositive ? d : -d;
  };

  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = dist(a);
    const db = dist(b);
    const inA = da >= -1e-4;
    const inB = db >= -1e-4;

    if (inA && inB) {
      out.push(b);
    } else if (inA && !inB) {
      const denom = da - db;
      const t = Math.abs(denom) > 1e-6 ? da / denom : 0;
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    } else if (!inA && inB) {
      const denom = da - db;
      const t = Math.abs(denom) > 1e-6 ? da / denom : 0;
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      out.push(b);
    }
  }
  return out;
}

/**
 * Formats a polygon as a CSS `polygon(...)` clip-path string in pixels.
 * @param {[number, number][]} poly
 * @returns {string}
 */
function toCssPolygon(poly) {
  if (poly.length < 3) return 'polygon(0px 0px, 0px 0px, 0px 0px)';
  return `polygon(${poly.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(', ')})`;
}

export class FlipBook {
  /**
   * @param {HTMLElement} container - Mount element for the book stage.
   * @param {Object} options
   * @param {import('./bookData.js').BookPageDef[]} options.pages
   * @param {'auto' | 'single' | 'spread'} [options.layoutMode='auto']
   * @param {number} [options.initialPage=1] - 1-based page number.
   * @param {(pageDef: any, bodyEl: HTMLElement) => void} [options.renderPageContent]
   * @param {(state: { page: number, total: number, spread: number[], mode: 'single' | 'spread', isCover: boolean, isEnd: boolean }) => void} [options.onPageChange]
   */
  constructor(container, options) {
    if (!container) {
      throw new Error('FlipBook requires a valid container HTMLElement.');
    }

    this.container = container;
    this.pages = options.pages || [];
    this.layoutPreference = options.layoutMode || 'auto';
    this.renderPageContent = options.renderPageContent || null;
    this.onPageChange = options.onPageChange || null;

    this.mode = 'single';
    this.currentPageIndex = clamp((options.initialPage || 1) - 1, 0, Math.max(0, this.pages.length - 1));
    this.spreadIndex = this._pageIndexToSpreadIndex(this.currentPageIndex);

    this.isLocked = false;
    this.hasTurnedOnce = false;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Active animation / drag state
    this.turnState = null; // { direction: 'next' | 'prev', progress: number, startMode: 'single' | 'spread', ... }
    this.rafId = null;

    // Pointer gesture tracking
    this.pointer = {
      active: false,
      id: null,
      startX: 0,
      startY: 0,
      lastX: 0,
      lastTime: 0,
      startTime: 0,
      vx: 0,
      intent: null, // null | 'horizontal' | 'vertical'
    };

    /** @type {HTMLElement[]} */
    this.pageNodes = [];
    this.slotWidth = 340;
    this.bookWidth = 340;
    this.bookHeight = 510;

    this._buildDOM();
    this._computeModeAndSize();
    this._syncView();
    this._bindEvents();

    // Ensure accurate measurement after initial browser layout pass
    if (typeof requestAnimationFrame !== 'undefined') {
      this._initRafId = requestAnimationFrame(() => {
        this._initRafId = null;
        this._computeModeAndSize();
        this._syncView();
      });
    }
  }

  /* ========================================================================
     DOM CONSTRUCTION
     ======================================================================== */

  _buildDOM() {
    this.container.innerHTML = '';

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'fb-stage';
    this.stageEl.setAttribute('role', 'region');
    this.stageEl.setAttribute('aria-label', 'Animated Book');

    this.bookEl = document.createElement('div');
    this.bookEl.className = 'fb-book';

    this.bookShadowEl = document.createElement('div');
    this.bookShadowEl.className = 'fb-book-shadow';

    this.stackLeftEl = document.createElement('div');
    this.stackLeftEl.className = 'fb-stack-left';

    this.stackRightEl = document.createElement('div');
    this.stackRightEl.className = 'fb-stack-right';

    // Static slots
    this.slotLeftEl = document.createElement('div');
    this.slotLeftEl.className = 'fb-slot fb-slot--left';

    this.slotRightEl = document.createElement('div');
    this.slotRightEl.className = 'fb-slot fb-slot--right';

    this.slotSingleEl = document.createElement('div');
    this.slotSingleEl.className = 'fb-slot fb-slot--single';

    // Underlying cast shadows
    this.underShadowLeftEl = document.createElement('div');
    this.underShadowLeftEl.className = 'fb-under-shadow fb-under-shadow--left';

    this.underShadowRightEl = document.createElement('div');
    this.underShadowRightEl.className = 'fb-under-shadow';

    // 3D turning leaf wrapped in isolated perspective stage (Spread Mode)
    this.turnStageEl = document.createElement('div');
    this.turnStageEl.className = 'fb-turn-stage';

    this.turnLeafEl = document.createElement('div');
    this.turnLeafEl.className = 'fb-turn-leaf';

    this.turnFrontEl = document.createElement('div');
    this.turnFrontEl.className = 'fb-turn-face fb-turn-face--front';

    this.turnBackEl = document.createElement('div');
    this.turnBackEl.className = 'fb-turn-face fb-turn-face--back';

    this.frontSheenEl = document.createElement('div');
    this.frontSheenEl.className = 'fb-curl-sheen';

    this.backSheenEl = document.createElement('div');
    this.backSheenEl.className = 'fb-curl-sheen';

    this.leafEdgeShadowEl = document.createElement('div');
    this.leafEdgeShadowEl.className = 'fb-leaf-edge-shadow';

    // Diagonal paper corner-peel stage (Single-Page Mobile Mode)
    this.peelStageEl = document.createElement('div');
    this.peelStageEl.className = 'fb-peel-stage';

    this.peelUnderShadowWrapEl = document.createElement('div');
    this.peelUnderShadowWrapEl.className = 'fb-peel-under-shadow-wrap';
    this.peelUnderBandEl = document.createElement('div');
    this.peelUnderBandEl.className = 'fb-peel-fold-band fb-peel-fold-band--under';
    this.peelUnderShadowWrapEl.appendChild(this.peelUnderBandEl);

    this.peelFrontEl = document.createElement('div');
    this.peelFrontEl.className = 'fb-peel-front';
    this.peelFrontBandEl = document.createElement('div');
    this.peelFrontBandEl.className = 'fb-peel-fold-band fb-peel-fold-band--front';
    this.peelFrontEl.appendChild(this.peelFrontBandEl);

    this.peelBackEl = document.createElement('div');
    this.peelBackEl.className = 'fb-peel-back';
    this.peelBackBandEl = document.createElement('div');
    this.peelBackBandEl.className = 'fb-peel-fold-band fb-peel-fold-band--back';
    this.peelBackEl.appendChild(this.peelBackBandEl);

    this.peelStageEl.appendChild(this.peelUnderShadowWrapEl);
    this.peelStageEl.appendChild(this.peelFrontEl);
    this.peelStageEl.appendChild(this.peelBackEl);

    this.cornerCueEl = document.createElement('div');
    this.cornerCueEl.className = 'fb-corner-cue';

    this.turnFrontEl.appendChild(this.frontSheenEl);
    this.turnBackEl.appendChild(this.backSheenEl);
    this.turnLeafEl.appendChild(this.turnFrontEl);
    this.turnLeafEl.appendChild(this.turnBackEl);
    this.turnLeafEl.appendChild(this.leafEdgeShadowEl);
    this.turnStageEl.appendChild(this.turnLeafEl);

    this.bookEl.appendChild(this.bookShadowEl);
    this.bookEl.appendChild(this.stackLeftEl);
    this.bookEl.appendChild(this.stackRightEl);
    this.bookEl.appendChild(this.slotLeftEl);
    this.bookEl.appendChild(this.slotRightEl);
    this.bookEl.appendChild(this.slotSingleEl);
    this.bookEl.appendChild(this.underShadowLeftEl);
    this.bookEl.appendChild(this.underShadowRightEl);
    this.bookEl.appendChild(this.peelStageEl);
    this.bookEl.appendChild(this.turnStageEl);
    this.bookEl.appendChild(this.cornerCueEl);

    this.stageEl.appendChild(this.bookEl);
    this.container.appendChild(this.stageEl);

    // Pre-build reusable DOM elements for all pages
    this.pageNodes = this.pages.map((pageDef) => this._createPageElement(pageDef));
  }

  /**
   * Creates a persistent DOM element for a single physical page.
   * Keeping one stable element per page preserves future audio/canvas/input states.
   *
   * @param {import('./bookData.js').BookPageDef} pageDef
   * @returns {HTMLElement}
   */
  _createPageElement(pageDef) {
    const page = document.createElement('article');
    page.className = 'fb-page';
    page.dataset.pageId = pageDef.id;
    page.dataset.pageNumber = String(pageDef.pageNumber);
    page.dataset.kind = pageDef.kind;
    page.style.backgroundColor = pageDef.kind === 'blank' ? '#f4efe4' : '#eae2d3';

    const crease = document.createElement('div');
    crease.className = 'fb-spine-crease';

    const body = document.createElement('div');
    body.className = 'fb-page-body';

    if (this.renderPageContent) {
      this.renderPageContent(pageDef, body);
    } else if (pageDef.kind === 'cover') {
      const frame = document.createElement('div');
      frame.className = 'fb-cover-frame';

      const title = document.createElement('h1');
      title.className = 'fb-cover-title';
      title.textContent = pageDef.title || 'Volume I';

      const rule = document.createElement('div');
      rule.className = 'fb-cover-rule';

      const subtitle = document.createElement('p');
      subtitle.className = 'fb-cover-subtitle';
      subtitle.textContent = pageDef.subtitle || '';

      frame.appendChild(title);
      frame.appendChild(rule);
      if (pageDef.subtitle) frame.appendChild(subtitle);
      body.appendChild(frame);

      const hint = document.createElement('div');
      hint.className = 'fb-cover-hint';
      hint.textContent = 'Swipe or tap edge to turn';
      this.coverHintEl = hint;
      body.appendChild(hint);
    }

    const footer = document.createElement('div');
    footer.className = 'fb-page-footer';

    // Show quiet folio numerals on interior pages (and endleaf)
    if (pageDef.kind !== 'cover') {
      const folio = document.createElement('span');
      folio.className = 'fb-folio';
      folio.textContent = String(pageDef.pageNumber).padStart(2, '0');
      footer.appendChild(folio);
    }

    page.appendChild(crease);
    page.appendChild(body);
    page.appendChild(footer);
    return page;
  }

  /* ========================================================================
     LAYOUT & RESPONSIVE GEOMETRY
     ======================================================================== */

  _shouldUseSpreadMode() {
    if (this.layoutPreference === 'single') return false;
    if (this.layoutPreference === 'spread') return true;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    return w >= 820 && w > h * 1.1;
  }

  _computeModeAndSize() {
    const prevMode = this.mode;
    this.mode = this._shouldUseSpreadMode() ? 'spread' : 'single';

    const stageW = this.stageEl.clientWidth || window.innerWidth;
    const stageH = this.stageEl.clientHeight || window.innerHeight;

    const isNarrow = stageW < 640;
    const padX = isNarrow ? 24 : 64;
    const padY = isNarrow ? 16 : 44;

    const availW = Math.max(220, stageW - padX);
    const availH = Math.max(300, stageH - padY);
    const pageAspect = 0.6667; // 2 : 3 book proportion

    if (this.mode === 'single') {
      let w = Math.min(availW, availH * pageAspect, 480);
      let h = w / pageAspect;
      if (h > availH) {
        h = availH;
        w = h * pageAspect;
      }
      this.slotWidth = Math.round(w);
      this.bookWidth = this.slotWidth;
      this.bookHeight = Math.round(h);
      this.bookEl.classList.remove('is-spread');
      this.bookEl.style.setProperty('--fb-slot-w', '100%');
      this.slotSingleEl.style.width = `${this.slotWidth}px`;
      this.turnLeafEl.style.width = `${this.slotWidth}px`;
    } else {
      const spreadAspect = pageAspect * 2;
      let w = Math.min(availW, availH * spreadAspect, 980);
      let h = w / spreadAspect;
      if (h > availH) {
        h = availH;
        w = h * spreadAspect;
      }
      this.bookWidth = Math.round(w);
      this.bookHeight = Math.round(h);
      this.slotWidth = Math.round(this.bookWidth / 2);
      this.bookEl.classList.add('is-spread');
      this.bookEl.style.setProperty('--fb-slot-w', '50%');
      this.slotLeftEl.style.width = `${this.slotWidth}px`;
      this.slotRightEl.style.width = `${this.slotWidth}px`;
      this.turnLeafEl.style.width = `${this.slotWidth}px`;
    }

    this.bookEl.style.width = `${this.bookWidth}px`;
    this.bookEl.style.height = `${this.bookHeight}px`;
    this.bookEl.style.setProperty('--fb-book-w', `${this.bookWidth}px`);
    this.bookEl.style.setProperty('--fb-book-h', `${this.bookHeight}px`);

    if (prevMode !== this.mode) {
      if (this.mode === 'spread') {
        this.spreadIndex = this._pageIndexToSpreadIndex(this.currentPageIndex);
      } else {
        const pair = this._getSpreadPair(this.spreadIndex);
        this.currentPageIndex = pair[1] !== null ? pair[1] : pair[0] ?? 0;
      }
    }
  }

  /**
   * Computes total spread steps for Spread Mode:
   * 0: [null, 0] (Front cover)
   * 1: [1, 2], 2: [3, 4], ..., last: [N-1, null] (if even count)
   */
  _getMaxSpreadIndex() {
    if (this.pages.length <= 1) return 0;
    return Math.ceil(this.pages.length / 2);
  }

  _getSpreadPair(spreadIdx) {
    if (spreadIdx <= 0) return [null, 0];
    const left = spreadIdx * 2 - 1;
    const right = spreadIdx * 2;
    return [
      left < this.pages.length ? left : null,
      right < this.pages.length ? right : null,
    ];
  }

  _pageIndexToSpreadIndex(pageIdx) {
    if (pageIdx <= 0) return 0;
    return Math.ceil(pageIdx / 2);
  }

  /* ========================================================================
     STATIC SLOT SYNCHRONIZATION
     ======================================================================== */

  _clearSlot(slotEl) {
    while (slotEl.firstChild) {
      slotEl.removeChild(slotEl.firstChild);
    }
  }

  _clearTurnFaces() {
    for (let i = this.turnFrontEl.children.length - 1; i >= 0; i--) {
      const child = this.turnFrontEl.children[i];
      if (child !== this.frontSheenEl) this.turnFrontEl.removeChild(child);
    }
    for (let i = this.turnBackEl.children.length - 1; i >= 0; i--) {
      const child = this.turnBackEl.children[i];
      if (child !== this.backSheenEl) this.turnBackEl.removeChild(child);
    }
  }

  _mountPageInSlot(slotEl, pageIdx, isLeftSide) {
    this._clearSlot(slotEl);
    if (pageIdx === null || pageIdx < 0 || pageIdx >= this.pageNodes.length) {
      slotEl.style.display = 'none';
      slotEl.style.backgroundColor = 'transparent';
      return;
    }
    const node = this.pageNodes[pageIdx];
    const pageDef = this.pages[pageIdx];
    node.classList.toggle('fb-page--left-side', isLeftSide);
    slotEl.style.display = 'block';
    slotEl.style.backgroundColor = pageDef?.kind === 'blank' ? '#f4efe4' : '#eae2d3';
    slotEl.appendChild(node);
  }

  _mountPageInFace(faceEl, sheenEl, pageIdx, isLeftSide) {
    for (let i = faceEl.children.length - 1; i >= 0; i--) {
      const child = faceEl.children[i];
      if (child !== sheenEl) faceEl.removeChild(child);
    }
    if (pageIdx === null || pageIdx < 0 || pageIdx >= this.pageNodes.length) {
      faceEl.style.display = 'none';
      faceEl.style.backgroundColor = 'transparent';
      return;
    }
    const node = this.pageNodes[pageIdx];
    const pageDef = this.pages[pageIdx];
    node.classList.toggle('fb-page--left-side', isLeftSide);
    faceEl.style.display = 'block';
    faceEl.style.backgroundColor = pageDef?.kind === 'blank' ? '#f4efe4' : '#eae2d3';
    faceEl.insertBefore(node, sheenEl);
  }

  _clearPeelFront() {
    for (let i = this.peelFrontEl.children.length - 1; i >= 0; i--) {
      const child = this.peelFrontEl.children[i];
      if (child !== this.peelFrontBandEl) this.peelFrontEl.removeChild(child);
    }
  }

  _mountPageInPeelFront(pageIdx) {
    this._clearPeelFront();
    if (pageIdx === null || pageIdx < 0 || pageIdx >= this.pageNodes.length) return;
    const node = this.pageNodes[pageIdx];
    const pageDef = this.pages[pageIdx];
    node.classList.remove('fb-page--left-side');
    this.peelFrontEl.style.backgroundColor = pageDef?.kind === 'blank' ? '#f4efe4' : '#eae2d3';
    this.peelFrontEl.insertBefore(node, this.peelFrontBandEl);
  }

  /**
   * Synchronizes the resting (non-turning) view of the book.
   */
  _syncView() {
    this.turnStageEl.classList.remove('is-active');
    this.peelStageEl.classList.remove('is-active');
    this.turnLeafEl.style.transform = '';
    this.turnLeafEl.style.opacity = '';
    this.peelFrontEl.style.clipPath = '';
    this.peelFrontEl.style.opacity = '';
    this.peelBackEl.style.clipPath = '';
    this.peelBackEl.style.transform = '';
    this.peelBackEl.style.opacity = '';
    this.underShadowLeftEl.style.opacity = '0';
    this.underShadowRightEl.style.opacity = '0';
    this._clearTurnFaces();
    this._clearPeelFront();

    if (this.mode === 'single') {
      this.slotLeftEl.style.display = 'none';
      this.slotRightEl.style.display = 'none';
      this._clearSlot(this.slotLeftEl);
      this._clearSlot(this.slotRightEl);

      this._mountPageInSlot(this.slotSingleEl, this.currentPageIndex, false);
      this.bookEl.style.transform = 'translateX(0px)';

      // Paper stack thickness indicators
      const hasLeftStack = this.currentPageIndex > 0;
      const hasRightStack = this.currentPageIndex < this.pages.length - 1;
      this.stackLeftEl.style.opacity = hasLeftStack ? '0.85' : '0';
      this.stackRightEl.style.opacity = hasRightStack ? '1' : '0';
      this.stackLeftEl.style.left = '-4px';
      this.stackRightEl.style.right = '-5px';
      this.cornerCueEl.style.display = hasRightStack ? 'block' : 'none';
    } else {
      this.slotSingleEl.style.display = 'none';
      this._clearSlot(this.slotSingleEl);

      const [leftIdx, rightIdx] = this._getSpreadPair(this.spreadIndex);
      this._mountPageInSlot(this.slotLeftEl, leftIdx, true);
      this._mountPageInSlot(this.slotRightEl, rightIdx, false);

      // Center single cover or open spread smoothly
      let shiftX = 0;
      if (leftIdx === null && rightIdx !== null) shiftX = -this.slotWidth / 2;
      else if (leftIdx !== null && rightIdx === null) shiftX = this.slotWidth / 2;
      this.bookEl.style.transform = `translateX(${shiftX}px)`;

      // Stack visibility aligned to open or closed cover
      this.stackLeftEl.style.opacity = leftIdx !== null && leftIdx > 0 ? '1' : '0';
      this.stackRightEl.style.opacity =
        rightIdx !== null && rightIdx < this.pages.length - 1 ? '1' : '0';
      this.stackLeftEl.style.left = leftIdx === null ? `${this.slotWidth - 4}px` : '-5px';
      this.stackRightEl.style.right = rightIdx === null ? `${this.slotWidth - 4}px` : '-5px';
      this.cornerCueEl.style.display =
        this.spreadIndex < this._getMaxSpreadIndex() ? 'block' : 'none';
    }

    if (this.coverHintEl) {
      this.coverHintEl.classList.toggle('is-hidden', this.hasTurnedOnce);
    }

    this._emitPageChange();
  }

  _emitPageChange() {
    if (!this.onPageChange) return;
    if (this.mode === 'single') {
      const pageNum = this.currentPageIndex + 1;
      this.onPageChange({
        page: pageNum,
        total: this.pages.length,
        spread: [pageNum],
        mode: 'single',
        isCover: this.currentPageIndex === 0,
        isEnd: this.currentPageIndex === this.pages.length - 1,
      });
    } else {
      const [l, r] = this._getSpreadPair(this.spreadIndex);
      const spread = [];
      if (l !== null) spread.push(l + 1);
      if (r !== null) spread.push(r + 1);
      const primary = r !== null ? r + 1 : l !== null ? l + 1 : 1;
      this.onPageChange({
        page: primary,
        total: this.pages.length,
        spread,
        mode: 'spread',
        isCover: this.spreadIndex === 0,
        isEnd: this.spreadIndex === this._getMaxSpreadIndex(),
      });
    }
  }

  /* ========================================================================
     3D PAGE TURN ENGINE
     ======================================================================== */

  canTurn(direction) {
    if (this.isLocked || this.pages.length <= 1) return false;
    if (this.mode === 'single') {
      return direction === 'next'
        ? this.currentPageIndex < this.pages.length - 1
        : this.currentPageIndex > 0;
    }
    return direction === 'next'
      ? this.spreadIndex < this._getMaxSpreadIndex()
      : this.spreadIndex > 0;
  }

  /**
   * Prepares the turning leaf and underlying slots for a turn in `direction`.
   * @param {'next' | 'prev'} direction
   * @param {number} [grabY=0.82] - Normalized vertical grab origin [0..1]
   */
  _beginTurn(direction, grabY = 0.82) {
    this._cancelAnimation();
    if (!this.canTurn(direction)) return false;

    this.hasTurnedOnce = true;
    if (this.coverHintEl) this.coverHintEl.classList.add('is-hidden');

    if (this.mode === 'single') {
      const fromIdx = this.currentPageIndex;
      const toIdx = direction === 'next' ? fromIdx + 1 : fromIdx - 1;

      // Forward: peel `fromIdx` off to reveal `toIdx`
      // Backward: peel `toIdx` back over `fromIdx` from the left spine
      const leafIdx = direction === 'next' ? fromIdx : toIdx;
      const underIdx = direction === 'next' ? toIdx : fromIdx;
      const leafDef = this.pages[leafIdx];

      this._mountPageInSlot(this.slotSingleEl, underIdx, false);
      this._mountPageInPeelFront(leafIdx);
      this.peelBackEl.style.backgroundColor = leafDef?.kind === 'blank' ? '#ebe3d3' : '#e2d8c5';

      this.turnState = {
        mode: 'single',
        direction,
        progress: 0,
        fromIdx,
        toIdx,
        grabY: clamp(grabY, 0.08, 0.92),
        dragLiftY: 0,
      };

      this.peelStageEl.classList.add('is-active');
      this.cornerCueEl.style.display = 'none';
      this._renderTurnFrame(0);
      return true;
    }

    const fromSpread = this.spreadIndex;
    const toSpread = direction === 'next' ? fromSpread + 1 : fromSpread - 1;
    const [fromL, fromR] = this._getSpreadPair(fromSpread);
    const [toL, toR] = this._getSpreadPair(toSpread);

    if (direction === 'next') {
      this._mountPageInSlot(this.slotLeftEl, fromL, true);
      this._mountPageInSlot(this.slotRightEl, toR, false);
      this._mountPageInFace(this.turnFrontEl, this.frontSheenEl, fromR, false);
      this._mountPageInFace(this.turnBackEl, this.backSheenEl, toL, true);
    } else {
      this._mountPageInSlot(this.slotLeftEl, toL, true);
      this._mountPageInSlot(this.slotRightEl, fromR, false);
      this._mountPageInFace(this.turnFrontEl, this.frontSheenEl, toR, false);
      this._mountPageInFace(this.turnBackEl, this.backSheenEl, fromL, true);
    }

    this.turnState = {
      mode: 'spread',
      direction,
      progress: 0,
      fromSpread,
      toSpread,
      fromL,
      fromR,
      toL,
      toR,
    };

    this.turnStageEl.classList.add('is-active');
    this.cornerCueEl.style.display = 'none';
    this._renderTurnFrame(0);
    return true;
  }

  /**
   * Renders a single frame of the page-turn animation at `progress` in [0, 1].
   *
   * @param {number} progress
   */
  _renderTurnFrame(progress) {
    if (!this.turnState) return;
    const p = clamp(progress, 0, 1);
    this.turnState.progress = p;

    const { mode, direction } = this.turnState;

    if (this.reducedMotion) {
      if (mode === 'single') {
        this.peelFrontEl.style.clipPath = 'none';
        this.peelBackEl.style.display = 'none';
        this.peelUnderShadowWrapEl.style.opacity = '0';
        this.peelFrontEl.style.opacity = direction === 'next' ? String(1 - p) : String(p);
      } else {
        this.turnLeafEl.style.transform = 'none';
        this.turnLeafEl.style.opacity = direction === 'next' ? String(1 - p) : String(p);
      }
      return;
    }

    if (mode === 'single') {
      const W = this.slotWidth;
      const H = this.bookHeight;
      const sweep = direction === 'next' ? p : 1 - p;

      if (sweep <= 0.002) {
        this.peelFrontEl.style.clipPath = 'none';
        this.peelFrontEl.style.opacity = '1';
        this.peelFrontBandEl.style.opacity = '0';
        this.peelBackEl.style.display = 'none';
        this.peelUnderShadowWrapEl.style.opacity = '0';
        return;
      }

      if (sweep >= 0.996) {
        this.peelFrontEl.style.opacity = '0';
        this.peelBackEl.style.display = 'none';
        this.peelUnderShadowWrapEl.style.opacity = '0';
        return;
      }

      // Corner being lifted: top-right if grabbed in upper half, bottom-right otherwise
      const isTopCorner = this.turnState.grabY < 0.45;
      const cx = W;
      const cy = isTopCorner ? 0 : H;

      // Natural diagonal arch: lifts corner at mid-turn and straightens cleanly toward spine at p=1
      const arch = Math.sin(sweep * Math.PI);
      const baseLift = H * 0.24 * arch;
      const pointerBias = (this.turnState.dragLiftY || 0) * (1 - sweep * 0.75);
      const maxVertical = (1 - sweep * 0.85) * (H * 0.44);

      const dx = W - sweep * (2.06 * W);
      let dy;
      if (isTopCorner) {
        const offset = clamp(baseLift + Math.max(-H * 0.1, pointerBias), 8 * arch, maxVertical);
        dy = cy + offset;
      } else {
        const offset = clamp(baseLift - Math.min(H * 0.1, pointerBias), 8 * arch, maxVertical);
        dy = cy - offset;
      }

      const vx = dx - cx;
      const vy = dy - cy;
      const len = Math.hypot(vx, vy) || 1;
      const nx = vx / len;
      const ny = vy / len;
      const mx = (cx + dx) * 0.5;
      const my = (cy + dy) * 0.5;

      const rect = [
        [0, 0],
        [W, 0],
        [W, H],
        [0, H],
      ];
      const keptPoly = clipPolygonByHalfPlane(rect, mx, my, nx, ny, true);
      const peeledPoly = clipPolygonByHalfPlane(rect, mx, my, nx, ny, false);

      // 1. Front page clipped to remaining unpeeled area
      if (keptPoly.length >= 3) {
        this.peelFrontEl.style.opacity = '1';
        this.peelFrontEl.style.clipPath = toCssPolygon(keptPoly);
      } else {
        this.peelFrontEl.style.opacity = '0';
      }

      // Orient shared fold-line gradient bands at (mx, my) along normal (nx, ny)
      const angleDeg = (Math.atan2(ny, nx) * 180) / Math.PI;
      const bandTransform = `translate3d(${(mx - 1100).toFixed(1)}px, ${(my - 1100).toFixed(1)}px, 0) rotate(${angleDeg.toFixed(2)}deg)`;

      this.peelFrontBandEl.style.transform = bandTransform;
      this.peelFrontBandEl.style.opacity = String(clamp(arch * 1.35, 0, 1).toFixed(3));

      this.peelUnderBandEl.style.transform = bandTransform;
      this.peelUnderShadowWrapEl.style.opacity = String(clamp((1 - sweep * 0.65) * Math.min(1, sweep * 5), 0, 1).toFixed(3));

      // 2. Curled-over paper underside reflected across the fold line
      if (peeledPoly.length >= 3) {
        const a = 1 - 2 * nx * nx;
        const b = -2 * nx * ny;
        const c = -2 * nx * ny;
        const d = 1 - 2 * ny * ny;
        const dotMn = mx * nx + my * ny;
        const tx = 2 * dotMn * nx;
        const ty = 2 * dotMn * ny;

        // Soft fade only as the flap clears past the left spine
        const flapOpacity = sweep < 0.78 ? 1 : clamp(1 - (sweep - 0.78) / 0.22, 0, 1);

        this.peelBackEl.style.display = 'block';
        this.peelBackEl.style.opacity = flapOpacity.toFixed(3);
        this.peelBackEl.style.clipPath = toCssPolygon(peeledPoly);
        this.peelBackEl.style.transform = `matrix(${a.toFixed(5)}, ${b.toFixed(5)}, ${c.toFixed(5)}, ${d.toFixed(5)}, ${tx.toFixed(2)}, ${ty.toFixed(2)})`;

        this.peelBackBandEl.style.transform = bandTransform;
        this.peelBackBandEl.style.opacity = '1';
      } else {
        this.peelBackEl.style.display = 'none';
      }
      return;
    }

    // Spread mode: full 180-degree leaf flip around the center spine
    const sweep = direction === 'next' ? p : 1 - p;
    const angle = -180 * sweep;
    const liftZ = Math.sin(sweep * Math.PI) * 24;

    this.turnLeafEl.style.opacity = '1';
    this.turnLeafEl.style.transform = `translate3d(0, 0, ${liftZ.toFixed(2)}px) rotateY(${angle.toFixed(2)}deg)`;

    // Position cast shadows cleanly on the two halves
    this.underShadowLeftEl.style.left = '0';
    this.underShadowLeftEl.style.width = '50%';
    this.underShadowRightEl.style.left = '50%';
    this.underShadowRightEl.style.width = '50%';

    if (sweep < 0.5) {
      const rightShadow = (1 - sweep * 2) * 0.55;
      this.underShadowRightEl.style.opacity = rightShadow.toFixed(3);
      this.underShadowLeftEl.style.opacity = '0';
    } else {
      const leftShadow = ((sweep - 0.5) * 2) * 0.35;
      this.underShadowRightEl.style.opacity = '0';
      this.underShadowLeftEl.style.opacity = leftShadow.toFixed(3);
    }

    // Specular curl highlight on active face
    const sheenIntensity = Math.sin(sweep * Math.PI);
    this.frontSheenEl.style.opacity = (sheenIntensity * 0.95).toFixed(3);
    this.frontSheenEl.style.transform = `translate3d(${(-sweep * 32).toFixed(1)}%, 0, 0)`;
    this.backSheenEl.style.opacity = (sheenIntensity * 0.95).toFixed(3);
    this.backSheenEl.style.transform = `translate3d(${((1 - sweep) * 32).toFixed(1)}%, 0, 0)`;
    this.leafEdgeShadowEl.style.opacity = (sheenIntensity * 0.75).toFixed(3);

    // Smoothly center book when opening front cover or closing back cover
    const { fromL, fromR, toL, toR } = this.turnState;
    const shiftStart =
      fromL === null && fromR !== null
        ? -this.slotWidth / 2
        : fromL !== null && fromR === null
          ? this.slotWidth / 2
          : 0;
    const shiftEnd =
      toL === null && toR !== null
        ? -this.slotWidth / 2
        : toL !== null && toR === null
          ? this.slotWidth / 2
          : 0;
    const shiftX = shiftStart + (shiftEnd - shiftStart) * p;
    this.bookEl.style.transform = `translateX(${shiftX.toFixed(1)}px)`;
  }

  /**
   * Smoothly animates the current active turn to `targetProgress` (0 = cancel, 1 = commit).
   *
   * @param {0 | 1} targetProgress
   * @param {boolean} [fromTap=false]
   * @param {number} [velocity=0] - Pointer flick velocity in px/ms
   */
  _animateTurnTo(targetProgress, fromTap = false, velocity = 0) {
    if (!this.turnState) return;
    this._cancelAnimation();

    const startProgress = this.turnState.progress;
    const distance = Math.abs(targetProgress - startProgress);

    // Duration adapts naturally to remaining distance and flick speed
    const baseMs = this.reducedMotion ? 160 : fromTap ? 490 : 380;
    const speedBoost = clamp(Math.abs(velocity) * 90, 0, 140);
    const duration = clamp(baseMs * (0.4 + 0.6 * distance) - speedBoost, 150, 520);

    const ease = fromTap ? EASE_TAP_TURN : EASE_DRAG_SETTLE;
    const startTime = performance.now();

    const tick = (now) => {
      const elapsed = now - startTime;
      const rawT = clamp(elapsed / duration, 0, 1);
      const easedT = ease(rawT);
      const current = startProgress + (targetProgress - startProgress) * easedT;

      this._renderTurnFrame(current);

      if (rawT < 1) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.rafId = null;
        this._finishTurn(targetProgress === 1);
      }
    };

    this.rafId = requestAnimationFrame(tick);
  }

  _finishTurn(committed) {
    if (!this.turnState) return;
    const state = this.turnState;
    this.turnState = null;

    if (committed) {
      if (state.mode === 'single') {
        this.currentPageIndex = state.toIdx;
        this.spreadIndex = this._pageIndexToSpreadIndex(this.currentPageIndex);
      } else {
        this.spreadIndex = state.toSpread;
        const pair = this._getSpreadPair(this.spreadIndex);
        this.currentPageIndex = pair[1] !== null ? pair[1] : pair[0] ?? 0;
      }
    }

    this._syncView();
  }

  _cancelAnimation() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /* ========================================================================
     PUBLIC NAVIGATION & EXTENSION API
     ======================================================================== */

  /** Turns one page (or spread) forward. */
  next(grabY = 0.82) {
    if (this.turnState) {
      this._finishTurn(this.turnState.progress > 0.5);
    }
    if (!this._beginTurn('next', grabY)) return false;
    this._animateTurnTo(1, true);
    return true;
  }

  /** Turns one page (or spread) backward. */
  prev(grabY = 0.82) {
    if (this.turnState) {
      this._finishTurn(this.turnState.progress > 0.5);
    }
    if (!this._beginTurn('prev', grabY)) return false;
    this._animateTurnTo(1, true);
    return true;
  }

  /**
   * Jumps directly to a 1-based page number (e.g. via scrubber or index).
   * @param {number} pageNumber
   */
  goToPage(pageNumber) {
    this._cancelAnimation();
    if (this.turnState) {
      this.turnState = null;
    }
    const targetIdx = clamp(pageNumber - 1, 0, this.pages.length - 1);
    this.currentPageIndex = targetIdx;
    this.spreadIndex = this._pageIndexToSpreadIndex(targetIdx);
    this.hasTurnedOnce = true;
    this._syncView();
  }

  /**
   * Switches layout mode (`'auto' | 'single' | 'spread'`).
   * @param {'auto' | 'single' | 'spread'} layoutMode
   */
  setLayoutMode(layoutMode) {
    this._cancelAnimation();
    if (this.turnState) {
      this.turnState = null;
    }
    this.layoutPreference = layoutMode;
    this._computeModeAndSize();
    this._syncView();
  }

  /**
   * Locks or unlocks page-turn navigation (useful for future audio/puzzle gates).
   * @param {boolean} locked
   */
  setNavigationLocked(locked) {
    this.isLocked = Boolean(locked);
  }

  /**
   * Returns the live DOM element for a 1-based page number so external modules
   * can attach audio controls, canvases, or listeners directly.
   * @param {number} pageNumber
   * @returns {HTMLElement | null}
   */
  getPageElement(pageNumber) {
    return this.pageNodes[pageNumber - 1] || null;
  }

  /* ========================================================================
     POINTER, KEYBOARD & RESIZE EVENTS
     ======================================================================== */

  _bindEvents() {
    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onResize = this._handleResize.bind(this);

    this.stageEl.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove, { passive: true });
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
    window.addEventListener('keydown', this._onKeyDown);

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this._onResize());
      this._resizeObserver.observe(this.container);
    } else {
      window.addEventListener('resize', this._onResize);
    }
  }

  _isInteractiveTarget(target) {
    if (!(target instanceof Element)) return false;
    return Boolean(
      target.closest('[data-no-flip], [data-interactive], button, a, input, textarea, select, label')
    );
  }

  _handlePointerDown(e) {
    if (!e.isPrimary || e.button > 0 || this.isLocked) return;
    if (this._isInteractiveTarget(e.target)) return;

    // Settle any mid-flight tap animation immediately if user grabs the page
    if (this.turnState && this.rafId !== null) {
      this._cancelAnimation();
      this._finishTurn(this.turnState.progress >= 0.5);
    }

    const now = performance.now();
    this.pointer = {
      active: true,
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastTime: now,
      startTime: now,
      vx: 0,
      intent: null,
    };
  }

  _handlePointerMove(e) {
    if (!this.pointer.active || e.pointerId !== this.pointer.id) return;

    const now = performance.now();
    const dx = e.clientX - this.pointer.startX;
    const dy = e.clientY - this.pointer.startY;
    const dt = Math.max(1, now - this.pointer.lastTime);

    // Exponentially smoothed horizontal velocity (px/ms)
    const instantVx = (e.clientX - this.pointer.lastX) / dt;
    this.pointer.vx = this.pointer.vx * 0.65 + instantVx * 0.35;
    this.pointer.lastX = e.clientX;
    this.pointer.lastTime = now;

    if (this.pointer.intent === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx) * 1.15) {
        this.pointer.intent = 'vertical';
        this.pointer.active = false;
        return;
      }
      this.pointer.intent = 'horizontal';
      const direction = dx < 0 ? 'next' : 'prev';
      const bookRect = this.bookEl.getBoundingClientRect();
      const grabY = (this.pointer.startY - bookRect.top) / Math.max(1, bookRect.height);
      if (!this._beginTurn(direction, grabY)) {
        this.pointer.active = false;
        return;
      }
    }

    if (this.pointer.intent === 'horizontal' && this.turnState) {
      const dragRange = Math.max(180, this.slotWidth * 0.85);
      const signedDx = this.turnState.direction === 'next' ? -dx : dx;
      const progress = clamp(signedDx / dragRange, 0, 1);
      if (this.turnState.mode === 'single') {
        this.turnState.dragLiftY = dy * 0.6;
      }
      this._renderTurnFrame(progress);
    }
  }

  _handlePointerUp(e) {
    if (!this.pointer.active || e.pointerId !== this.pointer.id) return;
    const ptr = { ...this.pointer };
    this.pointer.active = false;

    if (ptr.intent === 'horizontal' && this.turnState) {
      const dir = this.turnState.direction;
      const forwardVelocity = dir === 'next' ? -ptr.vx : ptr.vx;
      const p = this.turnState.progress;

      const shouldCommit =
        forwardVelocity > 0.25 || (p > 0.32 && forwardVelocity > -0.18);

      this._animateTurnTo(shouldCommit ? 1 : 0, false, forwardVelocity);
      return;
    }

    // Clean tap (no drag) -> check edge tap zones
    const elapsed = performance.now() - ptr.startTime;
    const dist = Math.hypot(e.clientX - ptr.startX, e.clientY - ptr.startY);
    if (dist < 10 && elapsed < 340) {
      const bookRect = this.bookEl.getBoundingClientRect();
      const relX = (e.clientX - bookRect.left) / Math.max(1, bookRect.width);
      const relY = (e.clientY - bookRect.top) / Math.max(1, bookRect.height);

      if (this.mode === 'single') {
        if (relX >= 0.68) this.next(relY);
        else if (relX <= 0.28) this.prev(relY);
      } else {
        // In spread mode, tapping right half advances, left half goes back
        if (relX >= 0.5) this.next(relY);
        else this.prev(relY);
      }
    }
  }

  _handleKeyDown(e) {
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      this.next();
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      this.prev();
    }
  }

  _handleResize() {
    if (this.turnState) {
      this._cancelAnimation();
      this._finishTurn(this.turnState.progress >= 0.5);
    }
    this._computeModeAndSize();
    this._syncView();
  }

  destroy() {
    this._cancelAnimation();
    if (this._initRafId) {
      cancelAnimationFrame(this._initRafId);
      this._initRafId = null;
    }
    this.stageEl.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
    window.removeEventListener('keydown', this._onKeyDown);

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
    } else {
      window.removeEventListener('resize', this._onResize);
    }
    this.container.innerHTML = '';
  }
}
