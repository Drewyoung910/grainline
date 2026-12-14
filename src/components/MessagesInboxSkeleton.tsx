import ChooseConversation from "@/components/ChooseConversation";

export default function MessagesInboxSkeleton() {
  // Mirrors the loaded inbox: on phones the list is the page; on desktop the
  // conversation rail fills the left pane and loads itself.
  return (
    <main className="lg:h-full" aria-busy="true" aria-label="Loading messages">
      <section className="mx-auto min-w-0 max-w-2xl px-4 pb-8 pt-5 sm:px-6 lg:hidden">
        <div className="pb-4">
          <div className="mb-4 flex items-center justify-between">
            <h1 className="font-display page-title">Messages</h1>
          </div>
          <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-10 w-full rounded-full" />
          <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse mt-3 h-11 w-full rounded-full" />
        </div>
        <ul className="grid gap-0.5">
          {Array.from({ length: 6 }).map((_, index) => (
            <li key={index} className="flex items-center gap-3 rounded-xl px-3 py-3">
              <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse size-10 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-3.5 w-2/3 rounded-full" />
                <div className="search-skeleton bg-[#EAE4D9] motion-safe:animate-pulse h-3 w-5/6 rounded-full" />
              </div>
            </li>
          ))}
        </ul>
      </section>
      <ChooseConversation />
    </main>
  );
}
