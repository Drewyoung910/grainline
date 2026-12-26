export default function CaseChangedNotice({ href }: { href: string }) {
  return (
    <main id="case-status" className="mx-auto max-w-4xl p-8">
      <p id="case-thread" role="status">This case changed while the order was loading.</p>
      {/* Request the current page from the server, even on this same URL. */}
      <a href={href} className="underline underline-offset-4">Reload the order and case</a>
    </main>
  );
}
