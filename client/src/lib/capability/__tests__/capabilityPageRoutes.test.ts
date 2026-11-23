import { expect, it } from "vitest";
import { createRouter, createMemoryHistory } from "vue-router";
import { MENU_PAGES } from "@nlistly/shared";
import { appRoutes } from "../../../__tests__/appRoutes";
import { resolveGuardDecision } from "../../platform/authGuard";

it("keeps My Team and My Discipline deep links aligned with contextual eligibility while preserving personal review links", () => {
  const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
  for (const role of ["user", "recruiter", "manager", "admin"] as const) {
    for (const [team, discipline] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const me = {
        role,
        firstName: "Fixture",
        capabilityAccess: { team, discipline },
      };
      for (const [path, allowed] of [
        ["/capability/team", team],
        ["/capability/team/skills", team],
        ["/capability/discipline", discipline],
        ["/capability/discipline/expectations", discipline],
        ["/capability/discipline/qualifications", discipline],
        ["/capability/discipline/exceptions", discipline],
        ["/capability/me", true],
        ["/capability/reviews/50?workspace=lead", true],
      ] as const) {
        expect(
          resolveGuardDecision(me, false, router.resolve(path).meta).kind,
          `${role}: ${path}, team=${team}, discipline=${discipline}`
        ).toBe(role === "admin" || allowed ? "allow" : "redirect");
      }
    }
  }
});

it("allows administrators to enter every registered menu destination without appointments or reports", () => {
  const router = createRouter({ history: createMemoryHistory(), routes: appRoutes() });
  for (const page of MENU_PAGES) {
    const route = router.resolve(page.to);
    expect(route.matched.length, page.to).toBeGreaterThan(0);
    expect(
      resolveGuardDecision({ role: "admin", firstName: "Fixture" }, false, route.meta).kind,
      page.to
    ).toBe("allow");
  }
});
