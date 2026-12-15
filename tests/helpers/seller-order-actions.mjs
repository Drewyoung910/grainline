import { loadWithStubs } from "./load-with-stubs.mjs";

// Share the real claim ref across the three forms even before the next
// render. Read the updated busy flag when a fixture renders again.
export function sellerOrderActions() {
  let busy = false;
  const claimed = { current: false };
  const actions = loadWithStubs("src/components/SellerOrderActions.tsx", {
    react: {
      createContext: () => ({ Provider: "provider" }),
      useContext: () => actions.default({}).props.value,
      useState: () => [busy, value => { busy = value; }],
      useRef: () => claimed,
    },
  });
  return actions;
}
