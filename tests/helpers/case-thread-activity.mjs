import { loadWithStubs } from "./load-with-stubs.mjs";

// Share the provider's real event guards between independently rendered controls.
export function caseThreadActivity() {
  const slots = [];
  let index, provider;
  const react = {
    createContext: () => ({ Provider: "provider" }),
    useContext: () => {
      index = 0;
      return provider.default({}).props.value;
    },
    useRef: value => slots[index++] ??= { current: value },
    useCallback: fn => fn,
    useState(initial) {
      const i = index++;
      slots[i] ??= initial;
      return [slots[i], value => { slots[i] = value; }];
    },
  };
  return {
    useCaseThread() {
      provider ??= loadWithStubs("src/components/CaseThreadActivity.tsx", { react });
      return provider.useCaseThread();
    },
  };
}
