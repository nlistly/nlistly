import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../db/schema.js";

/** Real PostgreSQL Drizzle builder/transaction with a SQLite driver substitute.
 * This is hermetic policy coverage, NOT PostgreSQL locking/isolation acceptance. */
export function notificationFixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE employees (id INTEGER PRIMARY KEY, namecode TEXT, firstName TEXT, lastName TEXT, email TEXT, securityRole TEXT, disabled INTEGER DEFAULT 0, lineManagerId INTEGER, orgUnitId INTEGER);
    CREATE TABLE org_units (id INTEGER PRIMARY KEY, name TEXT, parentId INTEGER);
    CREATE TABLE employee_org_scope_grants (employeeId INTEGER, orgUnitId INTEGER, includeDescendants INTEGER);
    CREATE TABLE rars (id INTEGER PRIMARY KEY, orgUnitId INTEGER, hiringManagerEmployeeId INTEGER, statusId INTEGER, createdByEmployeeId INTEGER, notes TEXT, why TEXT);
    CREATE TABLE rar_recruiters (rarId INTEGER, employeeId INTEGER);
    CREATE TABLE rar_statuses (id INTEGER PRIMARY KEY, stage TEXT);
    CREATE TABLE workflow_states (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE applicants (id INTEGER PRIMARY KEY, employeeId INTEGER UNIQUE);
    CREATE TABLE rar_applicants (id INTEGER PRIMARY KEY, rarId INTEGER, applicantId INTEGER, workflowStateId INTEGER);
    CREATE TABLE interviews (id INTEGER PRIMARY KEY, rarApplicantId INTEGER, interviewTypeId INTEGER, scheduledAt TEXT);
    CREATE TABLE interview_types (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE interview_panel_members (id INTEGER PRIMARY KEY, interviewId INTEGER, employeeId INTEGER, published INTEGER DEFAULT 0, finalSummary TEXT, UNIQUE(interviewId,employeeId));
    CREATE TABLE interview_review_decisions (id INTEGER PRIMARY KEY, interviewId INTEGER, note TEXT);
    CREATE TABLE interview_review_overrides (id INTEGER PRIMARY KEY, interviewId INTEGER);
    CREATE TABLE email_settings (setting_key TEXT PRIMARY KEY, value TEXT, version INTEGER, updated_by_employee_id INTEGER, updated_at TEXT);
    CREATE TABLE email_outbox (id INTEGER PRIMARY KEY, event_type TEXT, recipient_id INTEGER, event_key TEXT, window_key TEXT, tasks TEXT, state TEXT, attempts INTEGER, available_at TEXT, message_id TEXT, created_at TEXT, updated_at TEXT, UNIQUE(event_type,recipient_id,event_key,window_key));
    INSERT INTO org_units VALUES (1,'SDG',NULL),(2,'Other',NULL);
    INSERT INTO employees VALUES
      (1,'recruiter','Recruiter','One','recruiter@example.invalid','recruiter',0,NULL,1),
      (2,'manager','Manager','Two','manager@example.invalid','manager',0,NULL,1),
      (3,'panel','Panel','Three','panel@example.invalid','user',0,NULL,2),
      (4,'admin','Admin','Four','admin@example.invalid','admin',0,NULL,1),
      (5,'ancestor','Ancestor','Five','ancestor@example.invalid','manager',0,NULL,1);
    ALTER TABLE employees ADD COLUMN specialistAssignments TEXT NOT NULL DEFAULT '[]';
    UPDATE employees SET lineManagerId = 5 WHERE id = 2;
    INSERT INTO rar_statuses VALUES (1,'in_progress'),(2,'end');
    INSERT INTO workflow_states VALUES (1,'New'),(2,'Final assessment'),(3,'Rejected');
    INSERT INTO rars VALUES (10,1,2,1,4,'PRIVATE RAR NOTES','PRIVATE WHY'),(11,1,NULL,1,1,'PRIVATE LEGACY',NULL),(12,2,4,1,2,NULL,NULL);
    INSERT INTO rar_recruiters VALUES (10,1),(12,4);
    INSERT INTO applicants VALUES (900,NULL),(901,NULL),(1,NULL),(902,NULL);
    INSERT INTO rar_applicants VALUES (100,10,900,1),(101,10,901,1),(110,11,1,1),(120,12,902,1);
    INSERT INTO interview_types VALUES (1,'technical'),(2,'soft-skills');
    INSERT INTO interviews VALUES (20,100,1,'2026-11-13 00:00:00'),(21,101,2,'2026-11-11 00:00:00');
    INSERT INTO interview_panel_members VALUES (30,20,3,0,'PRIVATE SUMMARY'),(31,21,3,0,'PRIVATE DRAFT');
  `);
  const queries: { sql: string; params: unknown[] }[] = [];
  let failOutbox: Error | undefined;
  const client = {
    async query(options: { text: string; rowMode?: string }, params: unknown[] = []) {
      const text = options.text;
      queries.push({ sql: text, params });
      if (/^begin/i.test(text)) {
        sqlite.exec("BEGIN");
        return { rows: [], rowCount: null };
      }
      if (/^(commit|rollback)$/i.test(text)) {
        sqlite.exec(text);
        return { rows: [], rowCount: null };
      }
      if (/insert into email_outbox/i.test(text) && failOutbox) throw failOutbox;
      const values: SQLInputValue[] = [];
      // The recipient query binds one JSON object by role. Translate only that
      // shape, leaving any other PostgreSQL-specific expression to fail loudly.
      const translated = text.replace(
        /"employees"\."specialistAssignments" @> \$([1-9][0-9]*)::jsonb/g,
        (_match, index: string) => {
          const value = params[Number(index) - 1];
          if (
            typeof value !== "string" ||
            !/^\[\{"role":"(?:recruiter|induction)"\}\]$/.test(value)
          )
            throw new Error("Unsupported specialist recipient filter");
          return `exists (select 1 from json_each("employees"."specialistAssignments") assignment
            where json_extract(assignment.value, '$.role') = json_extract($${index}, '$[0].role'))`;
        }
      );
      const portable = translated.replace(/\$([1-9][0-9]*)/g, (_token, index: string) => {
        const value = params[Number(index) - 1];
        values.push(
          value instanceof Date
            ? value.toISOString()
            : typeof value === "boolean"
              ? Number(value)
              : (value as SQLInputValue)
        );
        return "?";
      });
      const statement = sqlite.prepare(portable);
      if (/^select/i.test(text) || /\breturning\b/i.test(text)) {
        statement.setReturnArrays(options.rowMode === "array");
        const rows = statement.all(...values);
        return { rows, rowCount: rows.length };
      }
      const result = statement.run(...values);
      return { rows: [], rowCount: Number(result.changes) };
    },
  };
  const database = drizzle(client as unknown as Client, { schema });
  return {
    database,
    sqlite,
    queries,
    failOutbox(error: Error) {
      failOutbox = error;
    },
    close: () => sqlite.close(),
  };
}
