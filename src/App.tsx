import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, FileText, RotateCcw } from 'lucide-react';
import { FlipBook } from './book/FlipBook.js';
import { createBookPages } from './book/bookData.js';

interface BookViewState {
  page: number;
  total: number;
  spread: number[];
  mode: 'single' | 'spread';
  isCover: boolean;
  isEnd: boolean;
}

export default function App() {
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const flipBookRef = useRef<FlipBook | null>(null);

  const pages = useMemo(() => createBookPages(12), []);
  const [layoutPref, setLayoutPref] = useState<'auto' | 'single' | 'spread'>('auto');
  const [viewState, setViewState] = useState<BookViewState>({
    page: 1,
    total: pages.length,
    spread: [1],
    mode: 'single',
    isCover: true,
    isEnd: false,
  });

  useEffect(() => {
    const container = stageContainerRef.current;
    if (!container) return;

    const book = new FlipBook(container, {
      pages,
      layoutMode: layoutPref,
      initialPage: 1,
      onPageChange: (nextState: BookViewState) => {
        setViewState(nextState);
      },
    });

    flipBookRef.current = book;

    return () => {
      book.destroy();
      flipBookRef.current = null;
    };
  }, [pages]);

  useEffect(() => {
    flipBookRef.current?.setLayoutMode(layoutPref);
  }, [layoutPref]);

  const handlePrev = () => flipBookRef.current?.prev();
  const handleNext = () => flipBookRef.current?.next();
  const handleGoTo = (targetPage: number) => flipBookRef.current?.goToPage(targetPage);

  const pageLabel =
    viewState.mode === 'spread' && viewState.spread.length === 2
      ? `${String(viewState.spread[0]).padStart(2, '0')}–${String(viewState.spread[1]).padStart(2, '0')}`
      : String(viewState.page).padStart(2, '0');

  const progressRatio =
    viewState.total > 1 ? (viewState.page - 1) / (viewState.total - 1) : 0;

  return (
    <div className="flex h-[100dvh] w-full flex-col bg-[#141312] text-[#F5F2EB]">
      {/* Minimal Top Bar */}
      <header className="flex h-11 shrink-0 items-center justify-between px-4 sm:px-6 border-b border-white/[0.06]">
        <span className="font-editorial text-lg font-medium tracking-wide text-[#F5F2EB] whitespace-nowrap shrink-0">
          Volume I
        </span>

        <div className="flex items-center gap-2 shrink-0">
          {/* Desktop/Tablet layout toggle */}
          <div className="hidden md:flex items-center gap-1 rounded-lg bg-white/[0.05] p-0.5">
            <button
              type="button"
              onClick={() => setLayoutPref('single')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewState.mode === 'single'
                  ? 'bg-white/15 text-[#F5F2EB]'
                  : 'text-[#A8A095] hover:text-[#F5F2EB]'
              }`}
              title="Single page view"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Single</span>
            </button>
            <button
              type="button"
              onClick={() => setLayoutPref('spread')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                viewState.mode === 'spread'
                  ? 'bg-white/15 text-[#F5F2EB]'
                  : 'text-[#A8A095] hover:text-[#F5F2EB]'
              }`}
              title="Two-page spread view"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Spread</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleGoTo(1)}
            disabled={viewState.isCover}
            aria-label="Return to cover"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium text-[#A8A095] transition-colors hover:text-[#F5F2EB] disabled:opacity-30 disabled:pointer-events-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-amber-400/70"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Cover</span>
          </button>
        </div>
      </header>

      {/* Book Stage (85%+ of viewport height) */}
      <main className="relative flex-1 min-h-0 w-full overflow-hidden">
        <div ref={stageContainerRef} className="absolute inset-0" />
      </main>

      {/* Thumb-Zone Bottom Navigation Bar */}
      <nav
        aria-label="Book page navigation"
        className="flex h-13 shrink-0 items-center justify-between gap-3 border-t border-white/[0.06] bg-[#141312]/95 px-3 pb-[env(safe-area-inset-bottom)] sm:px-6"
      >
        <button
          type="button"
          onClick={handlePrev}
          disabled={viewState.isCover}
          aria-label="Previous page"
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#D8D2C7] transition-colors hover:bg-white/[0.06] active:scale-95 disabled:opacity-25 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-amber-400/70"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>

        {/* Interactive Progress Rail + Unboxed Folio Counter */}
        <div className="flex flex-1 max-w-md items-center gap-3">
          <div
            className="relative flex h-8 flex-1 items-center"
            role="group"
            aria-label="Jump to page"
          >
            <div className="h-[2px] w-full rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full bg-[#D8CBB8] transition-transform duration-300 ease-out origin-left"
                style={{ transform: `scaleX(${Math.max(0.04, progressRatio)})` }}
              />
            </div>
            <input
              type="range"
              min={1}
              max={viewState.total}
              value={viewState.page}
              onChange={(e) => handleGoTo(Number(e.target.value))}
              aria-label="Page slider"
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
          </div>

          <span className="min-w-[54px] text-right text-xs font-medium tabular-nums tracking-wider text-[#A8A095] whitespace-nowrap shrink-0">
            {pageLabel} / {String(viewState.total).padStart(2, '0')}
          </span>
        </div>

        <button
          type="button"
          onClick={handleNext}
          disabled={viewState.isEnd}
          aria-label="Next page"
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#D8D2C7] transition-colors hover:bg-white/[0.06] active:scale-95 disabled:opacity-25 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-amber-400/70"
        >
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        </button>
      </nav>
    </div>
  );
}
