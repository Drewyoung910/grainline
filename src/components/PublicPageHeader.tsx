import type { ReactNode } from "react";

// Open editorial header for the footer pages: a small ruled kicker, a large
// display title and a lede, set straight on the page rather than in a card.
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
    <header className="border-b border-stone-200/80 pb-10 pt-2 sm:pb-12">
      <p className="mb-5 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#2C1F1A]/70">
        <span aria-hidden="true" className="h-px w-8 bg-[#2C1F1A]/35" />
        {eyebrow}
      </p>
      <h1 className="max-w-4xl font-display text-[clamp(2.25rem,5vw,3.75rem)] font-medium leading-[1.03] tracking-[-0.02em] text-neutral-950">
        {title}
      </h1>
      <div className="mt-5 max-w-2xl text-[17px] leading-8 text-neutral-600 sm:text-lg">
        {description}
      </div>
    </header>
  );
}
