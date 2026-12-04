import type { ReactNode } from "react";

export default function PublicPageHeader({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: ReactNode;
  description: ReactNode;
}) {
  return (
    <header className="relative isolate overflow-hidden rounded-[1.75rem] border border-stone-200/70 bg-[#EFEAE0] px-6 py-9 shadow-[0_24px_70px_-54px_rgba(44,31,26,0.9)] sm:px-10 sm:py-12">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-16 -top-20 -z-10 size-64 rounded-full bg-white/55 blur-3xl"
      />
      <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-amber-800">{eyebrow}</p>
      <h1 className="max-w-3xl font-display text-4xl font-semibold leading-[1.04] text-neutral-950 sm:text-5xl">
        {title}
      </h1>
      <div className="mt-4 max-w-2xl text-base leading-7 text-neutral-600 sm:text-lg">
        {description}
      </div>
    </header>
  );
}
