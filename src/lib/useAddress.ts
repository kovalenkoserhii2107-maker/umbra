import { useCallback, useRef } from "react";
import { useSearchParams } from "react-router-dom";

/** What the address holds now, for the hash router: "#/search?q=…". */
function currentParams() {
  const hash = window.location.hash;
  const at = hash.indexOf("?");
  return new URLSearchParams(at < 0 ? "" : hash.slice(at + 1));
}

/**
 * The address's parameters, and a way to change them. The router's own setter
 * builds the change on the address last drawn, so of two quick taps the second
 * undid the first (the tab just left came back with the next query). This one
 * builds it on the address itself.
 */
export function useAddress() {
  const [params, setParams] = useSearchParams();
  const set = useRef(setParams);
  set.current = setParams;
  const update = useCallback(
    (change: (now: URLSearchParams) => URLSearchParams) =>
      set.current(change(currentParams()), { replace: true }),
    [],
  );
  return [params, update] as const;
}
