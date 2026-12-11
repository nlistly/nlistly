import type { Permission, SecurityRole } from "@nlistly/shared";
import { canEditEmployee, hasPermission, rolePermissions } from "@nlistly/shared";
import { describe, expect, it } from "vitest";

describe("rolePermissions", () => {
  it("grants induction only to coordinators, managers and admins without broadening coordinator authority", () => {
    const coordinator = "induction";
    const grant = "manage:induction";
    expect(rolePermissions[coordinator]).toEqual([...rolePermissions.user, grant]);
    for (const [role, allowed] of [
      ["user", false],
      ["recruiter", false],
      [coordinator, true],
      ["manager", true],
      ["admin", true],
      [null, false],
      ["unknown" as SecurityRole, false],
      ["constructor" as SecurityRole, false],
    ] as const)
      expect(hasPermission(role, grant)).toBe(allowed);
    expect(canEditEmployee("manager", coordinator)).toBe(false);
    expect(canEditEmployee("admin", coordinator)).toBe(true);
    expect(canEditEmployee(coordinator, "user")).toBe(false);
  });
  it.each(["user", "recruiter", "manager", "admin"] as SecurityRole[])(
    "separates transfer and team action grants for %s",
    (role) => {
      const allowed = (permission: string) => hasPermission(role, permission as Permission);
      expect(allowed("view:teams")).toBe(true);
      expect(allowed("manage:teams")).toBe(role === "manager" || role === "admin");
      expect(allowed("import:workday")).toBe(role !== "user");
      // Appointments add narrowly scoped import authority, never a new app tier.
      expect(allowed("import:historical-assessments")).toBe(role === "admin");
      expect(allowed("export:data")).toBe(role === "admin");
    }
  );
  it("grants each role the permissions defined for it", () => {
    expect(hasPermission("user", "manage:rar")).toBe(false);
    expect(hasPermission("user", "manage:settings")).toBe(false);

    expect(hasPermission("recruiter", "manage:rar")).toBe(true);
    expect(hasPermission("recruiter", "manage:applicants")).toBe(true);
    expect(hasPermission("recruiter", "manage:interviews")).toBe(true);
    expect(hasPermission("recruiter", "manage:people")).toBe(false);
    expect(hasPermission("recruiter", "manage:settings")).toBe(false);

    expect(hasPermission("manager", "manage:people")).toBe(true);
    expect(hasPermission("manager", "manage:question-bank")).toBe(true);
    expect(hasPermission("manager", "manage:review-decisions")).toBe(true);
    expect(hasPermission("manager", "manage:rar")).toBe(true);
    expect(hasPermission("manager", "manage:security")).toBe(false);
    expect(hasPermission("manager", "view:settings")).toBe(false);

    expect(hasPermission("admin", "manage:security")).toBe(true);
    expect(hasPermission("admin", "manage:settings")).toBe(true);
    expect(hasPermission("admin", "view:settings")).toBe(true);
    expect(hasPermission("admin", "manage:people")).toBe(true);
    expect(hasPermission("admin", "manage:interviews")).toBe(true);
    expect(hasPermission("admin", "manage:review-decisions")).toBe(true);
  });

  it("grants delete:people only to admin", () => {
    expect(hasPermission("user", "delete:people")).toBe(false);
    expect(hasPermission("recruiter", "delete:people")).toBe(false);
    expect(hasPermission("manager", "delete:people")).toBe(false);
    expect(hasPermission("admin", "delete:people")).toBe(true);
  });

  it("grants delete:questions only to admin (a manager disables instead)", () => {
    expect(hasPermission("user", "delete:questions")).toBe(false);
    expect(hasPermission("recruiter", "delete:questions")).toBe(false);
    expect(hasPermission("manager", "delete:questions")).toBe(false);
    expect(hasPermission("admin", "delete:questions")).toBe(true);
    expect(hasPermission("manager", "manage:question-bank")).toBe(true);
  });

  it("grants manage:review-decisions only to manager and admin", () => {
    expect(hasPermission("user", "manage:review-decisions")).toBe(false);
    expect(hasPermission("recruiter", "manage:review-decisions")).toBe(false);
    expect(hasPermission("manager", "manage:review-decisions")).toBe(true);
    expect(hasPermission("admin", "manage:review-decisions")).toBe(true);
  });

  it("grants view:reports from the recruiter tier up (a read, separate from manage:applicants)", () => {
    expect(hasPermission("user", "view:reports")).toBe(false);
    expect(hasPermission("recruiter", "view:reports")).toBe(true);
    expect(hasPermission("manager", "view:reports")).toBe(true);
    expect(hasPermission("admin", "view:reports")).toBe(true);
  });

  it("retains the cumulative chain for base roles", () => {
    const roles: SecurityRole[] = ["user", "manager", "admin"];
    for (const role of roles) {
      for (const lower of roles.filter(
        (lowerRole) => roles.indexOf(lowerRole) < roles.indexOf(role)
      )) {
        for (const permission of rolePermissions[lower]) {
          expect(rolePermissions[role].includes(permission)).toBe(true);
        }
      }
    }
  });

  it("keeps candidate offer outcomes separate from manager operations", () => {
    expect(hasPermission("recruiter", "manage:offer-outcomes")).toBe(true);
    expect(hasPermission("manager", "manage:offer-outcomes")).toBe(false);
    expect(hasPermission("admin", "manage:offer-outcomes")).toBe(true);
  });

  it("defaults to no access for an unknown or missing role", () => {
    expect(hasPermission(undefined, "manage:people")).toBe(false);
    expect(hasPermission(null, "manage:people")).toBe(false);
  });
});

describe("canEditEmployee", () => {
  it("lets an admin edit anyone", () => {
    for (const target of ["user", "recruiter", "manager", "admin"] as SecurityRole[]) {
      expect(canEditEmployee("admin", target)).toBe(true);
    }
  });

  it("lets a manager edit only non-privileged employees", () => {
    expect(canEditEmployee("manager", "user")).toBe(true);
    expect(canEditEmployee("manager", "recruiter")).toBe(false);
    expect(canEditEmployee("manager", "manager")).toBe(false);
    expect(canEditEmployee("manager", "admin")).toBe(false);
  });

  it("never lets a lower role edit employees", () => {
    for (const actor of ["user", "recruiter"] as SecurityRole[]) {
      for (const target of ["user", "recruiter", "manager", "admin"] as SecurityRole[]) {
        expect(canEditEmployee(actor, target)).toBe(false);
      }
    }
  });
});
