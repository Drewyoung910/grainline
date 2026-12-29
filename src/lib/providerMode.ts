function testMode(name: string, key: string | undefined, test: RegExp, live: RegExp) {
  if (key && test.test(key)) return true;
  if (key && live.test(key)) return false;
  throw new Error(`${name} does not declare test or live mode`);
}

/**
 * True when payments and postage are both real or both test. If only postage is
 * live, a test order buys real postage that Grainline pays for. If only payments
 * are live, a real order ships with a label no carrier will accept.
 */
export function paymentsAndPostageModesMatch(env: Record<string, string | undefined> = process.env) {
  return testMode("STRIPE_SECRET_KEY", env.STRIPE_SECRET_KEY, /^(?:sk|rk)_test_/, /^(?:sk|rk)_live_/)
    === testMode("SHIPPO_API_KEY", env.SHIPPO_API_KEY, /^shippo_test_/, /^shippo_live_/);
}
