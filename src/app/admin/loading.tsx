function Pulse({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-[#EFEAE0] ${className}`} />;
}

export default function AdminLoading() {
  return (
    <main className="space-y-6" aria-busy="true" aria-label="Loading admin page">
      <header className="space-y-3">
        <Pulse className="h-7 w-44" />
        <Pulse className="h-4 w-72 max-w-full" />
      </header>
      <section className="card-section divide-y divide-neutral-100">
        {Array.from({ length: 7 }).map((_, index) => (
          <div key={index} className="grid grid-cols-[1fr_auto] gap-4 px-4 py-4">
            <div className="space-y-2">
              <Pulse className="h-4 w-48 max-w-full" />
              <Pulse className="h-3 w-72 max-w-full" />
            </div>
            <Pulse className="h-8 w-24 max-w-[30vw]" />
          </div>
        ))}
      </section>
    </main>
  );
}
