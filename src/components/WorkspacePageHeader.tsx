import type { ReactNode } from "react";

// One header for every Workshop and My account page: the title, an optional
// line under it, and the page's actions on the right, lined up with the
// bottom of the text. Pages used to each build their own, so subtitles,
// gaps and button positions drifted from page to page.
export default function WorkspacePageHeader({
  title,
  description,
  actions,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Anything that belongs to the header, such as section tabs. */
  children?: ReactNode;
}) {
  return (
    <header className="mb-6 space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="font-display page-title">{title}</h1>
          {description ? (
            <div className="mt-1.5 text-sm text-neutral-500">{description}</div>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </header>
  );
}
