import { db } from "../index.js";
import { readDatabaseSnapshot } from "../readSnapshot.js";
import { loadOrganisationScope } from "../organisation/organisation.js";
import { withOperationalScope } from "../scope/operationalScope.js";
import type { InductionListQuery, InductionManualInput } from "@nlistly/shared";
import { actor, inWrite, type Database, type Reader } from "./common.js";
import { list, detail } from "./read.js";
import { cohortRow, manual, manualOptions } from "./intake.js";
import type { InductionOperator } from "./scope.js";
import * as admin from "./admin.js";
import * as work from "./workflow.js";
import * as discussion from "./discussion.js";

export function createInductionStore(database: Database = db) {
  const read = <T>(
    username: string,
    action: (connection: Reader, operator: InductionOperator) => Promise<T>,
    admin = false
  ) =>
    readDatabaseSnapshot(database, async (connection) => {
      // POST previews can inherit detached pre-parser scope. Bind authority to
      // this same snapshot before any actor, scoped row or reference-data read.
      const scope = await loadOrganisationScope(connection, username);
      return withOperationalScope(scope, async () =>
        action(connection, await actor(connection, username, admin))
      );
    });
  return {
    list: (username: string, q: InductionListQuery) =>
      read(username, (conn, op) => list(conn, op, q)),
    detail: (username: string, id: number) => read(username, (conn, op) => detail(conn, op, id)),
    manualOptions: (username: string, q: Parameters<typeof manualOptions>[2]) =>
      read(username, (conn, op) => manualOptions(conn, op, q)),
    manual: (username: string, input: InductionManualInput) =>
      inWrite(database, username, (tx, op) => manual(tx, op, username, input)),
    cohorts: (username: string, q: Parameters<typeof admin.cohorts>[2]) =>
      read(username, (conn, op) => admin.cohorts(conn, op, q)),
    members: (username: string, id: number, q: InductionListQuery) =>
      read(username, async (conn, op) => {
        await cohortRow(conn, id);
        return list(conn, op, { ...q, cohortId: id });
      }),
    placementOptions: (username: string, id: number) =>
      read(username, (conn, op) => work.placementOptions(conn, op, id)),
    dates: (username: string, id: number, input: Parameters<typeof work.updateDates>[4]) =>
      inWrite(database, username, (tx, op) => work.updateDates(tx, op, username, id, input)),
    cohort: (username: string, id: number, input: Parameters<typeof work.updateCohort>[4]) =>
      inWrite(database, username, (tx, op) => work.updateCohort(tx, op, username, id, input)),
    previewPlacement: (
      username: string,
      id: number,
      input: Parameters<typeof work.previewPlacement>[3]
    ) => read(username, (conn, op) => work.previewPlacement(conn, op, id, input)),
    confirmPlacement: (
      username: string,
      id: number,
      input: Parameters<typeof work.confirmPlacement>[4],
      token: string
    ) =>
      inWrite(database, username, (tx, op) =>
        work.confirmPlacement(tx, op, username, id, input, token)
      ),
    previewReopen: (username: string, id: number) =>
      inWrite(database, username, (tx, op) => work.previewReopen(tx, op, id)),
    confirmReopen: (username: string, id: number, token: string, reason: string) =>
      inWrite(database, username, (tx, op) =>
        work.confirmReopen(tx, op, username, id, token, reason)
      ),
    phase: (username: string, id: number, input: Parameters<typeof work.movePhase>[4]) =>
      inWrite(database, username, (tx, op) => work.movePhase(tx, op, username, id, input)),
    task: (
      username: string,
      id: number,
      taskId: number,
      input: Parameters<typeof work.updateTask>[5]
    ) =>
      inWrite(database, username, (tx, op) => work.updateTask(tx, op, username, id, taskId, input)),
    close: (
      username: string,
      id: number,
      expected: number,
      lifecycle: "completed" | "cancelled",
      reason?: string
    ) =>
      inWrite(database, username, (tx, op) =>
        work.close(tx, op, username, id, expected, lifecycle, reason)
      ),
    settings: (username: string) => read(username, (conn) => admin.settings(conn), true),
    note: (username: string, id: number, change: Parameters<typeof discussion.changeNote>[4]) =>
      inWrite(database, username, (tx, op) => discussion.changeNote(tx, op, username, id, change)),
    emailPreference: (username: string) => read(username, discussion.emailPreference),
    saveEmailPreference: (username: string, enabled: boolean) =>
      inWrite(database, username, (tx, op) =>
        discussion.saveEmailPreference(tx, op, username, enabled)
      ),
    saveCategory: (
      username: string,
      input: Parameters<typeof admin.saveCategory>[3],
      id?: number,
      expected?: number
    ) =>
      inWrite(
        database,
        username,
        (tx, op) => admin.saveCategory(tx, op, username, input, id, expected),
        true
      ),
    saveTemplate: (
      username: string,
      input: Parameters<typeof admin.saveTemplate>[3],
      id?: number,
      expected?: number
    ) =>
      inWrite(
        database,
        username,
        (tx, op) => admin.saveTemplate(tx, op, username, input, id, expected),
        true
      ),
    deleteCohort: (username: string, id: number, expectedRevision: number) =>
      inWrite(
        database,
        username,
        (tx, op) => admin.deleteCohort(tx, op, username, id, expectedRevision),
        true
      ),
    saveCohort: (
      username: string,
      input: Parameters<typeof admin.saveCohort>[3],
      id?: number,
      expected?: number
    ) =>
      inWrite(
        database,
        username,
        (tx, op) => admin.saveCohort(tx, op, username, input, id, expected),
        true
      ),
  };
}
export type InductionStore = ReturnType<typeof createInductionStore>;
