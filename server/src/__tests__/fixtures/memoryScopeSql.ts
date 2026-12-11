import type { OrgScopeSnapshot } from "@nlistly/shared";
import { currentOperationalScope } from "../../db/scope/operationalScope.js";
type Row = Record<string, unknown>;
type Joined = Record<string, Row | undefined>;
export function memorySql(
  expression: string,
  params: unknown[],
  joined: Joined,
  rows: Record<string, Row[]>,
  suppliedScope: OrgScopeSnapshot | undefined = currentOperationalScope()
): unknown {
  let index = 0;
  const bound = expression
    .replace(/"([\w]+)"/g, "`$1`")
    .replace(/\b(osr|osa|osi|osp|ospi|ospa|ospp)\.`([\w]+)`/g, "$1.$2")
    .replace(/\$(\d+)/g, (_token, position: string) => `__param_${Number(position) - 1}__`)
    .replace(/\?/g, () => `__param_${index++}__`);
  const scope = suppliedScope;
  const read = (text: string): unknown => {
    const trimmed = text.trim();
    const param = /^__param_(\d+)__$/.exec(trimmed);
    if (param) return params[Number(param[1])];
    const binary = /^binary\s+(.+)$/i.exec(trimmed);
    if (binary) return read(binary[1]!);
    const exactCollation = /^(.+) collate `C`$/i.exec(trimmed);
    if (exactCollation) return read(exactCollation[1]!);
    const lowered = /^lower\(trim\((.+)\)\)$/i.exec(trimmed);
    if (lowered) {
      const value = read(lowered[1]!);
      return value == null ? null : String(value).trim().toLowerCase();
    }
    const column = /^`?([\w]+)`?\.`?([\w]+)`?$/.exec(trimmed);
    if (column) {
      const key =
        column[1] === "rar_applicants" && column[2] === "applicantId"
          ? "applicantProfileId"
          : column[2]!;
      return joined[column[1]!]?.[key];
    }
    if (/^null$/i.test(trimmed)) return null;
    if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === "true";
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
    throw new Error(`Unsupported test SQL operand: ${trimmed}`);
  };
  const rarVisible = (rar: Row | undefined) =>
    Boolean(
      rar &&
      scope &&
      (scope.isAdministrator ||
        scope.orgUnitIds.includes(Number(rar.orgUnitId)) ||
        scope.employeeIds.includes(Number(rar.hiringManagerEmployeeId)) ||
        (rows.rar_recruiters ?? []).some(
          (link) => link.rarId === rar.id && link.employeeId === scope.actorEmployeeId
        ))
    );
  const applicationVisible = (application: Row | undefined) =>
    Boolean(
      application && rarVisible((rows.rars ?? []).find((rar) => rar.id === application.rarId))
    );
  function outer(expression: string): string {
    let result = expression.trim();
    while (result.startsWith("(")) {
      let depth = 0,
        closing = -1;
      for (let i = 0; i < result.length; i++) {
        if (result[i] === "(") depth++;
        if (result[i] === ")" && --depth === 0) {
          closing = i;
          break;
        }
      }
      if (closing !== result.length - 1) break;
      result = result.slice(1, -1).trim();
    }
    return result;
  }
  function split(text: string, operator: "and" | "or"): string[] {
    let depth = 0,
      start = 0;
    const parts: string[] = [];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "(") depth++;
      if (text[i] === ")") depth--;
      const token = ` ${operator} `;
      if (!depth && text.slice(i, i + token.length).toLowerCase() === token) {
        parts.push(text.slice(start, i));
        start = i + token.length;
        i = start - 1;
      }
    }
    return parts.length ? [...parts, text.slice(start)] : [text];
  }
  function evaluate(raw: string): unknown {
    const text = outer(raw);
    // Match the production authority wrapper before interpreting comparisons
    // inside it. Unknown functions and subqueries must still fail closed.
    const coalescedAuthority = /^coalesce\(([\s\S]+),\s*false\)$/i.exec(text);
    if (coalescedAuthority) return evaluate(coalescedAuthority[1]!) ?? false;
    const conditional = /^case when ([\s\S]+) then ([\s\S]+) else null end$/i.exec(text);
    if (conditional) return evaluate(conditional[1]!) ? read(conditional[2]!) : null;
    const or = split(text, "or");
    if (or.length > 1) return or.some((part) => Boolean(evaluate(part)));
    const and = split(text, "and");
    if (and.length > 1) return and.every((part) => Boolean(evaluate(part)));
    if (/^not\s+/i.test(text)) return !evaluate(text.replace(/^not\s+/i, ""));
    if (/^exists\s*\(/i.test(text)) {
      if (!scope) return false;
      const reviewLifecycle =
        /^exists \(select 1 from `(interview_review_(?:overrides|decisions))` where `\1`\.`interviewId` = (.+?)\)$/i.exec(
          text
        );
      if (reviewLifecycle) {
        const interviewId = read(reviewLifecycle[2]!);
        return (rows[reviewLifecycle[1]!] ?? []).some((row) => row.interviewId === interviewId);
      }
      const recruiter =
        /^exists \(select 1 from `rar_recruiters` where \(`rar_recruiters`\.`rarId` = (.+?) and `rar_recruiters`\.`employeeId` = (.+?)\)\)$/i.exec(
          text
        );
      if (recruiter) {
        const rarId = read(recruiter[1]!),
          employeeId = read(recruiter[2]!);
        return (rows.rar_recruiters ?? []).some(
          (row) => row.rarId === rarId && row.employeeId === employeeId
        );
      }
      const panelIdentity =
        /^exists \(select 1 from interviews ospi join rar_applicants ospa on ospa\.id = ospi\.rarApplicantId join applicants ospp on ospp\.id = ospa\.applicantId where ospi\.id = (.+?) and ospp\.employeeId = (.+?)\)$/i.exec(
          text
        );
      if (panelIdentity) {
        const interviewId = read(panelIdentity[1]!),
          employeeId = read(panelIdentity[2]!);
        const booking =
          interviewId == null
            ? undefined
            : (rows.interviews ?? []).find((row) => row.id === interviewId);
        const application =
          booking?.rarApplicantId == null
            ? undefined
            : (rows.rar_applicants ?? []).find((row) => row.id === booking.rarApplicantId);
        const person =
          application?.applicantProfileId == null
            ? undefined
            : (rows.applicants ?? []).find((row) => row.id === application.applicantProfileId);
        return employeeId != null && person?.employeeId != null && person.employeeId === employeeId;
      }
      const interview =
        /from interviews osi join rar_applicants osa[\s\S]*?where osi\.id = (.+?) and /i.exec(text);
      if (interview) {
        const booking = (rows.interviews ?? []).find((row) => row.id === read(interview[1]!));
        return applicationVisible(
          (rows.rar_applicants ?? []).find((row) => row.id === booking?.rarApplicantId)
        );
      }
      const panel =
        /from interview_panel_members osp where osp\.interviewId = (.+?) and osp\.employeeId = (.+)\)$/i.exec(
          text
        );
      if (panel)
        return (rows.interview_panel_members ?? []).some(
          (row) => row.interviewId === read(panel[1]!) && row.employeeId === read(panel[2]!)
        );
      const simpleRar = /from rars osr where osr\.id = (.+?) and /i.exec(text);
      if (simpleRar)
        return rarVisible((rows.rars ?? []).find((rar) => rar.id === read(simpleRar[1]!)));
      const application =
        /from rar_applicants osa join rars osr[\s\S]*?where osa\.id = (.+?) and /i.exec(text);
      if (application)
        return applicationVisible(
          (rows.rar_applicants ?? []).find((app) => app.id === read(application[1]!))
        );

      const shared =
        /from rar_applicants osa join rars osr[\s\S]*?where osa\.applicantId = (.+?) and not /i.exec(
          text
        );
      if (shared)
        return (rows.rar_applicants ?? []).some(
          (app) => app.applicantProfileId === read(shared[1]!) && !applicationVisible(app)
        );
      throw new Error(`Unsupported test SQL subquery: ${text}`);
    }
    const dateAdd = /^date_add\((.+?), interval (.+?) minute\) > (.+)$/i.exec(text);
    const pgDateAdd = /^\(?(.+?)\s*\+\s*\(?(.+?)\s*\*\s*interval '1 minute'\)?\)? > (.+)$/i.exec(
      text
    );
    const utcMillis = (value: unknown) =>
      value instanceof Date
        ? value.getTime()
        : new Date(String(value).replace(/Z$/, "") + "Z").getTime();
    if (dateAdd)
      return (
        utcMillis(read(dateAdd[1]!)) + Number(read(dateAdd[2]!)) * 60_000 >
        utcMillis(read(dateAdd[3]!))
      );
    if (pgDateAdd)
      return (
        utcMillis(read(pgDateAdd[1]!)) + Number(read(pgDateAdd[2]!)) * 60_000 >
        utcMillis(read(pgDateAdd[3]!))
      );
    const containment = /^(`employees`\.`specialistAssignments`) @> (__param_\d+__)::jsonb$/.exec(
      text
    );
    if (containment) {
      const encoded = read(containment[2]!);
      if (typeof encoded !== "string") throw new Error("Specialist filter must be serialized JSON");
      const filters: unknown = JSON.parse(encoded);
      if (
        !Array.isArray(filters) ||
        filters.length !== 1 ||
        !filters[0] ||
        typeof filters[0] !== "object"
      )
        throw new Error("Unexpected specialist assignment filter");
      const filter = filters[0] as Record<string, unknown>;
      const columns = Object.keys(filter);
      if (
        columns.length !== 1 ||
        !(
          typeof filter.role === "string" ||
          (Array.isArray(filter.departmentIds) &&
            filter.departmentIds.length === 1 &&
            Number.isSafeInteger(filter.departmentIds[0]))
        )
      )
        throw new Error("Unexpected specialist assignment filter");
      const assignments = read(containment[1]!);
      if (assignments === undefined) return false; // Synthetic legacy rows omit the empty default.
      if (!Array.isArray(assignments)) throw new Error("Invalid specialist assignment fixture");
      return assignments.some((assignment: Record<string, unknown>) =>
        typeof filter.role === "string"
          ? assignment.role === filter.role
          : Array.isArray(assignment.departmentIds) &&
            assignment.departmentIds.includes((filter.departmentIds as number[])[0])
      );
    }
    const comparison = /^(.+?)\s*(<>|>=|<=|=|>|<)\s*(.+)$/.exec(text);
    if (comparison) {
      let a = read(comparison[1]!),
        b = read(comparison[3]!);
      if (a instanceof Date) {
        a = utcMillis(a);
        b = utcMillis(b);
      }
      switch (comparison[2]) {
        case "=":
          return a === b;
        case "<>":
          return a !== b;
        case ">=":
          return (a as number) >= (b as number);
        case "<=":
          return (a as number) <= (b as number);
        case ">":
          return (a as number) > (b as number);
        case "<":
          return (a as number) < (b as number);
      }
    }
    const within = /^(.+?) in \(([^)]+)\)$/i.exec(text);
    if (within) return within[2]!.split(",").some((item) => read(item) === read(within[1]!));
    const isNotNull = /^(.+?) is not null$/i.exec(text);
    if (isNotNull) return read(isNotNull[1]!) != null;
    const isNull = /^(.+?) is null$/i.exec(text);
    if (isNull) return read(isNull[1]!) == null;
    return read(text);
  }
  return evaluate(bound);
}
