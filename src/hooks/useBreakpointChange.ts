"use client";

import { useEffect, useRef } from "react";

/**
 * Calls `onChange` whenever `query` starts or stops matching. Popups whose
 * owner is shown on only one side of a breakpoint (desktop vs phone header,
 * sidebar vs filter sheet) close here, or they stay open while hidden and
 * come back stale after the next resize.
 */
export function useBreakpointChange(query: string, onChange: () => void) {
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  useEffect(() => {
    const media = window.matchMedia(query);
    const handle = () => onChangeRef.current();
    media.addEventListener("change", handle);
    return () => media.removeEventListener("change", handle);
  }, [query]);
}
