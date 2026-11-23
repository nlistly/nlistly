import type { GuardMeta } from "@/lib/platform/authGuard";

declare module "vue-router" {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- RouteMeta uses declaration merging.
  interface RouteMeta extends GuardMeta {}
}
