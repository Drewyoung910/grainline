// Skeleton for /messages/[id]: the same white thread pane as the page, with a
// header, a few bubbles and the pinned composer, so opening a thread doesn't
// flash a different layout first.
export default function ThreadLoading() {
  return (
    <main data-messages-app className="h-[calc(100svh-var(--site-header-offset))] min-h-0 w-full max-w-full overflow-x-clip bg-[#F7F5F0] lg:h-full" aria-busy="true" aria-label="Loading">
      <div className="flex h-full w-full min-w-0 flex-col">
        <header className="shrink-0 border-b border-stone-200/70 bg-white px-3 py-2.5 sm:px-5 sm:py-3">
          <div className="flex items-center gap-3">
            <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse size-9 shrink-0 rounded-full lg:hidden" />
            <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse size-10 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1">
              <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-4 w-40 max-w-full rounded-full" />
            </div>
            <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse size-9 shrink-0 rounded-full" />
          </div>
        </header>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 pt-3">
          <div className="w-full min-h-0 min-w-0 max-w-full flex-1 touch-pan-y space-y-3 overflow-x-hidden overscroll-contain px-4 sm:px-6">
            <div className="flex justify-start">
              <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-9 w-56 max-w-[70%] rounded-[1.15rem]" />
            </div>
            <div className="flex justify-end">
              <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-9 w-40 max-w-[70%] rounded-[1.15rem]" />
            </div>
            <div className="flex justify-start">
              <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-16 w-72 max-w-[70%] rounded-[1.15rem]" />
            </div>
            <div className="flex justify-end">
              <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-9 w-28 max-w-[70%] rounded-[1.15rem]" />
            </div>
          </div>
        </div>

        <div className="w-full min-w-0 max-w-full shrink-0 overflow-x-clip border-t border-dashed border-stone-200/70 bg-[#F7F5F0] px-3 pt-3 [padding-bottom:calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5 lg:pb-4">
          <div className="flex w-full min-w-0 items-end gap-2 rounded-[1.4rem] border border-[#2C1F1A]/16 bg-white py-1.5 pl-4 pr-1.5 shadow-[0_4px_14px_-12px_rgba(44,31,26,0.75)]">
            <div className="h-9 flex-1" />
            <div className="size-11 shrink-0 rounded-full bg-[#2C1F1A]/30" />
          </div>
        </div>
      </div>
    </main>
  );
}
