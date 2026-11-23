import { describe, it, expect } from "vitest";
import { resolveGuardDecision, decisionToRoute, type GuardMeta } from "../authGuard";

const PROTECTED: GuardMeta = { requiresAuth: true };
const SETTINGS: GuardMeta = { requiresAuth: true, requiresPermission: "view:settings" };
const QUESTION_BANK: GuardMeta = { requiresAuth: true, requiresPermission: "manage:question-bank" };
const PUBLIC: GuardMeta = {};

const signedOut = null;
const normalUser = { role: "user" as const, firstName: "Ann" };
const manager = { role: "manager" as const, firstName: "Mo" };
const admin = { role: "admin" as const, firstName: "Al" };

describe("resolveGuardDecision", () => {
  it("grants appointed leads only the historical import route, not recruitment, export or team writes", () => {
    const lead = { ...normalUser, historicalImportAllowed: true };
    const route = (requiresPermission: GuardMeta["requiresPermission"]) => ({
      requiresAuth: true,
      requiresPermission,
    });
    expect(resolveGuardDecision(lead, false, route("import:historical-assessments"))).toEqual({
      kind: "allow",
    });
    expect(
      resolveGuardDecision(normalUser, false, route("import:historical-assessments")).kind
    ).toBe("redirect");
    for (const permission of ["import:workday", "export:data", "manage:teams"] as const)
      expect(resolveGuardDecision(lead, false, route(permission)).kind).toBe("redirect");
    expect(
      resolveGuardDecision({ ...lead, role: null }, false, route("import:historical-assessments"))
        .kind
    ).toBe("access-error");
  });
  it("allows any public route regardless of session", () => {
    expect(resolveGuardDecision(signedOut, false, PUBLIC)).toEqual({ kind: "allow" });
    expect(resolveGuardDecision(admin, false, PUBLIC)).toEqual({ kind: "allow" });
  });

  it("redirects an unauthenticated user away from a protected route (replace)", () => {
    expect(resolveGuardDecision(signedOut, false, PROTECTED)).toEqual({
      kind: "redirect",
      path: "/login",
      replace: true,
    });
  });

  it("routes an access-error navigation (no usable session + access-error flag) to the access-error outcome, not a plain redirect", () => {
    expect(resolveGuardDecision(null, true, PROTECTED)).toEqual({
      kind: "access-error",
      path: "/login",
      replace: true,
    });
  });

  it("allows an authenticated user with a person record on a protected route", () => {
    expect(resolveGuardDecision(normalUser, false, PROTECTED)).toEqual({ kind: "allow" });
  });

  it("allows an admin on a route requiring view:settings", () => {
    expect(resolveGuardDecision(admin, false, SETTINGS)).toEqual({ kind: "allow" });
  });

  it("redirects a plain user (no view:settings) away from the settings route, non-replace", () => {
    expect(resolveGuardDecision(normalUser, false, SETTINGS)).toEqual({
      kind: "redirect",
      path: "/",
      replace: false,
    });
  });

  it("lets a manager read the question bank but a plain user cannot", () => {
    expect(resolveGuardDecision(manager, false, QUESTION_BANK)).toEqual({ kind: "allow" });
    expect(resolveGuardDecision(normalUser, false, QUESTION_BANK)).toEqual({
      kind: "redirect",
      path: "/",
      replace: false,
    });
  });

  it("rejects a raw roleless session even on a permission-free protected route", () => {
    expect(resolveGuardDecision({ role: null, firstName: "Taylor" }, false, PROTECTED)).toEqual({
      kind: "access-error",
      path: "/login",
      replace: true,
    });
  });
  it("treats a session with a null role as no application access, not a permission-only denial", () => {
    const nullRole = { role: null, firstName: "X" };
    expect(resolveGuardDecision(nullRole, false, SETTINGS)).toEqual({
      kind: "access-error",
      path: "/login",
      replace: true,
    });
  });
});

describe("decisionToRoute", () => {
  it("passes an allow decision through as true", () => {
    expect(decisionToRoute({ kind: "allow" })).toBe(true);
  });

  it("maps a redirect decision to its path + replace flag", () => {
    expect(decisionToRoute({ kind: "redirect", path: "/login", replace: true })).toEqual({
      path: "/login",
      replace: true,
    });
  });

  it("maps an access-error decision to its path + replace flag", () => {
    expect(decisionToRoute({ kind: "access-error", path: "/login", replace: true })).toEqual({
      path: "/login",
      replace: true,
    });
  });
});
