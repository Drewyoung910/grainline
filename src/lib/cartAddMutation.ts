export type CartAddMutationResult<T> =
  | { ok: true; item: T | null }
  | { ok: false; reason: "quantity_limit" };

export type CartListingStockProjection = {
  projected: number;
  addable: number;
  exceedsAvailable: boolean;
};

/**
 * Project listing-wide stock after adding one cart line.
 *
 * Variants choose presentation and price; they do not create independent
 * stock pools. `inCart` therefore includes every option line for the listing.
 */
export function projectCartListingStock(
  available: number,
  inCart: number,
  requested: number,
): CartListingStockProjection {
  const addable = Math.max(0, available - inCart);
  const projected = inCart + requested;
  return {
    projected,
    addable,
    exceedsAvailable: projected > available,
  };
}

type CartAddMutationInput<T> = {
  existingQuantity: number | null;
  madeToOrder: boolean;
  create: () => Promise<T>;
  markMadeToOrder: () => Promise<unknown>;
  increment: () => Promise<{ count: number }>;
  readUpdated: () => Promise<T | null>;
};

/**
 * Apply one cart-line mutation after the owning Cart row has been locked.
 *
 * PostgreSQL aborts a transaction after a unique-constraint violation. Do not
 * attempt an insert and catch P2002 when the locked read already found the
 * line; choose create or update before issuing the write.
 */
export async function applyCartAddMutation<T>(
  input: CartAddMutationInput<T>,
): Promise<CartAddMutationResult<T>> {
  if (input.existingQuantity == null) {
    return { ok: true, item: await input.create() };
  }

  if (input.madeToOrder) {
    // The cart lock protects this read. Repeated clicks on a custom piece
    // are a no-op. A former stock line may still need its quantity corrected.
    if (input.existingQuantity !== 1) await input.markMadeToOrder();
    return { ok: true, item: await input.readUpdated() };
  } else {
    const updated = await input.increment();
    if (updated.count === 0) {
      return { ok: false, reason: "quantity_limit" };
    }
  }

  return { ok: true, item: await input.readUpdated() };
}
