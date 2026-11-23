import { onScopeDispose, ref } from "vue";

export function useDisplay() {
  const mdAndUp = ref(true);
  const mobile = ref(false);

  const query = window.matchMedia("(min-width: 840px)");
  const apply = (matches: boolean) => {
    mdAndUp.value = matches;
    mobile.value = !matches;
  };
  apply(query.matches);

  const onChange = (event: MediaQueryListEvent) => apply(event.matches);
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", onChange);
    onScopeDispose(() => query.removeEventListener("change", onChange));
  } else {
    query.addListener(onChange);
    onScopeDispose(() => query.removeListener(onChange));
  }

  return { mdAndUp, mobile };
}
