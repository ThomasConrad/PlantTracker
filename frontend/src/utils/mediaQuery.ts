import { createSignal, onCleanup } from "solid-js";

/** Reactive `window.matchMedia` result. Call from within a component. */
export function createMediaQuery(query: string) {
  const media = window.matchMedia(query);
  const [matches, setMatches] = createSignal(media.matches);
  const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
  media.addEventListener("change", onChange);
  onCleanup(() => media.removeEventListener("change", onChange));
  return matches;
}
