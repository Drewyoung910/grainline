// A restored browser tab can still display controls rendered for a previous
// account. This value may only refuse stale work; authentication and database
// ownership remain the authority for every request.
export const RENDERED_ACCOUNT_HEADER = "X-Grainline-Rendered-Account";

export function renderedAccountChanged(request: Request, authenticatedClerkId: string) {
  const renderedClerkId = request.headers.get(RENDERED_ACCOUNT_HEADER);
  return renderedClerkId !== null && renderedClerkId !== authenticatedClerkId;
}
