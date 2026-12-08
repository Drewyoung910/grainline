export default function InboxLoading() {
  return (
    <main aria-busy="true" aria-label="Loading messages" className="min-h-[24rem] space-y-5 px-4 py-6">
      <div className="h-8 w-40 motion-safe:animate-pulse rounded bg-[#EAE4D9]" />
      <div className="h-10 w-full motion-safe:animate-pulse rounded-full bg-[#EAE4D9]" />
      <div className="divide-y divide-stone-200/60">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex items-center gap-3 py-4">
            <div className="size-10 shrink-0 motion-safe:animate-pulse rounded-full bg-[#EAE4D9]" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-2/3 motion-safe:animate-pulse rounded bg-[#EAE4D9]" />
              <div className="h-3 w-5/6 motion-safe:animate-pulse rounded bg-[#EAE4D9]" />
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
