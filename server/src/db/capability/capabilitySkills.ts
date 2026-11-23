import type {
  CapabilitySkillCategory,
  CapabilitySkillItem,
  CapabilitySkillRequest,
  CapabilitySkillRequestDecision,
  CapabilitySkillsAdministration,
  CapabilitySkillsCatalogue,
  CapabilitySkillsPerson,
  CapabilitySkillsProfile,
} from "@nlistly/shared";

import { and, asc, eq, inArray } from "drizzle-orm";
import {
  hasPermission,
  reportingSubtreeIds,
  roleOrder,
  capabilitySkillRelationships,
  type CapabilityActor,
  type CapabilitySkillRelationship,
} from "@nlistly/shared";
import { db } from "../index.js";
import {
  capabilityEmployeeSkills,
  capabilitySkillCategories,
  capabilitySkillItems,
  capabilitySkillRequests,
  employees,
  auditEvents,
} from "../schema.js";
import { readDatabaseSnapshot } from "../readSnapshot.js";
import { resolveCapabilityActor } from "../../features/capability/capabilityAccess.js";
import { CapabilityError } from "../../features/capability/capabilityError.js";
import {
  inputObject,
  invalidInput,
  plainText,
  positiveInteger,
} from "../../features/capability/capabilityInput.js";

type Database = typeof db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Reader = Database | Transaction;
type Category = typeof capabilitySkillCategories.$inferSelect;
type Item = typeof capabilitySkillItems.$inferSelect;
const categoryColumns = {
  id: capabilitySkillCategories.id,
  name: capabilitySkillCategories.name,
  active: capabilitySkillCategories.active,
  version: capabilitySkillCategories.version,
};
const itemColumns = {
  id: capabilitySkillItems.id,
  categoryId: capabilitySkillItems.categoryId,
  name: capabilitySkillItems.name,
  description: capabilitySkillItems.description,
  active: capabilitySkillItems.active,
  version: capabilitySkillItems.version,
};
const currentRole = (role: string | null) =>
  roleOrder.find((candidate) => candidate === role) ?? null;
async function actorFrom(connection: Reader, username: string) {
  return resolveCapabilityActor(username, async (name) => {
    const [row] = await connection
      .select({
        id: employees.id,
        username: employees.namecode,
        securityRole: employees.securityRole,
        disabled: employees.disabled,
      })
      .from(employees)
      .where(eq(employees.namecode, name));
    return row ? { ...row, securityRole: currentRole(row.securityRole) } : undefined;
  });
}
async function catalogueFrom(connection: Reader): Promise<CapabilitySkillsCatalogue> {
  const categories = await connection
    .select(categoryColumns)
    .from(capabilitySkillCategories)
    .orderBy(asc(capabilitySkillCategories.name), asc(capabilitySkillCategories.id));
  const items = await connection
    .select(itemColumns)
    .from(capabilitySkillItems)
    .orderBy(asc(capabilitySkillItems.name), asc(capabilitySkillItems.id));
  return { categories, items };
}

const notFound = () => new CapabilityError(404, "not_found", "Record not found");
const conflict = (code: string, message: string) => new CapabilityError(409, code, message);
const fullName = (row: { firstName: string; lastName: string }) =>
  `${row.firstName} ${row.lastName}`.trim();
async function scopedPeople(connection: Reader, actor: CapabilityActor) {
  const graph = await connection
    .select({
      id: employees.id,
      lineManagerId: employees.lineManagerId,
      firstName: employees.firstName,
      lastName: employees.lastName,
      disabled: employees.disabled,
      securityRole: employees.securityRole,
    })
    .from(employees)
    .orderBy(asc(employees.id));
  let ids: number[];
  try {
    ids = reportingSubtreeIds(actor.employeeId, graph);
  } catch {
    throw conflict("organisation_hierarchy_invalid", "Organisation hierarchy requires correction");
  }
  const scope = new Set(ids);
  return graph.filter(
    (row) =>
      scope.has(row.id) &&
      !row.disabled &&
      hasPermission(currentRole(row.securityRole), "view:capability")
  );
}
async function profileFrom(
  connection: Reader,
  employeeId: number,
  actor: CapabilityActor,
  person?: { firstName: string; lastName: string }
): Promise<CapabilitySkillsProfile> {
  const [owner] = person
    ? [person]
    : await connection
        .select({ firstName: employees.firstName, lastName: employees.lastName })
        .from(employees)
        .where(eq(employees.id, employeeId));
  if (!owner) throw notFound();
  const entries = await connection
    .select({
      id: capabilityEmployeeSkills.id,
      itemId: capabilityEmployeeSkills.itemId,
      relationship: capabilityEmployeeSkills.relationship,
      createdAt: capabilityEmployeeSkills.createdAt,
    })
    .from(capabilityEmployeeSkills)
    .where(eq(capabilityEmployeeSkills.employeeId, employeeId))
    .orderBy(asc(capabilityEmployeeSkills.id));
  return {
    employeeId,
    name: fullName(owner),
    canEdit: actor.employeeId === employeeId,
    entries: entries.map((row) => ({
      id: row.id,
      itemId: row.itemId,
      relationship: row.relationship,
      addedAt: row.createdAt.toISOString(),
    })),
  };
}

async function audit(
  tx: Transaction,
  actor: CapabilityActor,
  entityType: string,
  entityId: number,
  action: string,
  details: Record<string, number | string | boolean | null>
) {
  await tx.insert(auditEvents).values({
    entityType,
    entityId,
    action,
    changedBy: actor.username,
    changedByEmployeeId: actor.employeeId,
    details,
  });
}
async function lockCategories(tx: Transaction, ids: number[]) {
  const wanted = [...new Set(ids)].sort((a, b) => a - b);
  const rows = await tx
    .select()
    .from(capabilitySkillCategories)
    .where(inArray(capabilitySkillCategories.id, wanted))
    .orderBy(asc(capabilitySkillCategories.id))
    .for("update");
  if (rows.length !== wanted.length) return invalidInput();
  return rows;
}
async function lockItem(tx: Transaction, id: number) {
  const [peek] = await tx
    .select({ categoryId: capabilitySkillItems.categoryId })
    .from(capabilitySkillItems)
    .where(eq(capabilitySkillItems.id, id));
  if (!peek) return invalidInput();
  const [category] = await lockCategories(tx, [peek.categoryId]);
  const [item] = await tx
    .select()
    .from(capabilitySkillItems)
    .where(eq(capabilitySkillItems.id, id))
    .for("update");
  if (!item || item.categoryId !== peek.categoryId)
    throw conflict("catalogue_changed", "Catalogue changed; refresh before trying again");
  return { item, category: category! };
}
function requireAvailable(item: Item, category: Category) {
  if (!item.active || !category.active)
    throw conflict("item_unavailable", "Select an active item in an active category");
}

function requireSettings(actor: CapabilityActor) {
  if (!hasPermission(actor.securityRole, "manage:settings"))
    throw new CapabilityError(403, "settings_access_denied", "Settings administration required");
}
function checkVersion(row: { version: number }, version: number) {
  if (row.version !== version)
    throw conflict(
      "stale_version",
      "Refresh and compare before saving; your changes have not been applied"
    );
}
function translateWriteError(error: unknown): never {
  const seen = new Set<unknown>();
  let cause = error;
  while (cause && typeof cause === "object" && !seen.has(cause)) {
    seen.add(cause);
    if ("code" in cause) {
      if (cause.code === "23505")
        throw conflict(
          "duplicate_skill_entry",
          "This entry already exists; select the existing catalogue entry or refresh pending requests"
        );
      if (["23503", "23001", "23514", "22001", "22021"].includes(String(cause.code)))
        return invalidInput();
      if (["40001", "40P01"].includes(String(cause.code)))
        throw conflict(
          "concurrent_change",
          "A concurrent change occurred; refresh before trying again"
        );
    }
    cause = "cause" in cause ? cause.cause : undefined;
  }
  throw error;
}
const now = () => {
  const time = new Date();
  time.setUTCMilliseconds(0);
  return time;
};

async function requestsFrom(
  connection: Reader,
  employeeId?: number
): Promise<CapabilitySkillRequest[]> {
  const rows = await connection
    .select({
      request: capabilitySkillRequests,
      firstName: employees.firstName,
      lastName: employees.lastName,
    })
    .from(capabilitySkillRequests)
    .innerJoin(employees, eq(employees.id, capabilitySkillRequests.employeeId))
    .where(
      employeeId === undefined ? undefined : eq(capabilitySkillRequests.employeeId, employeeId)
    )
    .orderBy(asc(capabilitySkillRequests.id));
  return rows.map(({ request: row, firstName, lastName }) => ({
    id: row.id,
    employeeId: row.employeeId,
    employeeName: fullName({ firstName, lastName }),
    categoryId: row.categoryId,
    name: row.name,
    reason: row.reason,
    state: row.state,
    itemId: row.itemId,
    supersededByRequestId: row.supersededByRequestId,
    decisionReason: row.decisionReason,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    version: row.version,
  }));
}

export function createCapabilitySkillsStore(database: Database = db): CapabilitySkillsStore {
  async function ownWrite<T>(
    username: string,
    run: (tx: Transaction, actor: CapabilityActor) => Promise<T>,
    admin = false
  ) {
    return database
      .transaction(
        async (tx) => {
          const before = await actorFrom(tx, username);
          const [row] = await tx
            .select({
              id: employees.id,
              username: employees.namecode,
              disabled: employees.disabled,
              securityRole: employees.securityRole,
            })
            .from(employees)
            .where(eq(employees.id, before.employeeId))
            .for("update");
          const actor = await resolveCapabilityActor(username, async () =>
            row ? { ...row, securityRole: currentRole(row.securityRole) } : undefined
          );
          if (admin) requireSettings(actor);
          return run(tx, actor);
        },
        { isolationLevel: "read committed" }
      )
      .catch(translateWriteError);
  }
  return {
    async decideRequest(
      id: number,
      value: unknown,
      username: string
    ): Promise<CapabilitySkillRequest> {
      positiveInteger(id);
      const body = capabilitySkillInputs.decision(value);
      return ownWrite(
        username,
        async (tx, actor) => {
          // Catalogue parents/items precede request locks, including approvals.
          // A newly inserted item is rolled back if the later pending CAS loses.
          const [peek] = await tx
            .select()
            .from(capabilitySkillRequests)
            .where(eq(capabilitySkillRequests.id, id));
          if (!peek) return invalidInput();
          checkVersion(peek, body.version);
          if (peek.state !== "pending")
            throw conflict("request_decided", "This request has already been decided");
          let itemId: number | null = null;
          let createdItem: CapabilitySkillItem | undefined;
          if (body.decision === "approve") {
            if (body.itemId !== null) {
              const { item, category } = await lockItem(tx, body.itemId);
              requireAvailable(item, category);
              itemId = item.id;
            } else {
              const [category] = await lockCategories(tx, [body.categoryId]);
              if (!category!.active)
                throw conflict("item_unavailable", "Select an active category");
              [createdItem] = await tx
                .insert(capabilitySkillItems)
                .values({
                  categoryId: body.categoryId,
                  name: body.name,
                  description: body.description,
                  active: true,
                  version: 1,
                  createdByEmployeeId: actor.employeeId,
                })
                .returning(itemColumns);
              itemId = createdItem!.id;
            }
          }
          const [request] = await tx
            .select()
            .from(capabilitySkillRequests)
            .where(eq(capabilitySkillRequests.id, id))
            .for("update");
          if (!request) return invalidInput();
          checkVersion(request, body.version);
          if (request.state !== "pending")
            throw conflict("request_decided", "This request has changed or already been decided");
          const state = body.decision === "approve" ? "approved" : "rejected";
          const [updated] = await tx
            .update(capabilitySkillRequests)
            .set({
              state,
              itemId,
              supersededByRequestId: null,
              decisionReason: body.decisionReason,
              decidedAt: now(),
              decidedByEmployeeId: actor.employeeId,
              version: body.version + 1,
            })
            .where(
              and(
                eq(capabilitySkillRequests.id, id),
                eq(capabilitySkillRequests.version, body.version),
                eq(capabilitySkillRequests.state, "pending")
              )
            )
            .returning({ id: capabilitySkillRequests.id });
          if (!updated) throw conflict("stale_version", "Refresh before deciding");
          if (createdItem)
            await audit(tx, actor, "capability_skill_item", createdItem.id, "skill_item_created", {
              categoryId: createdItem.categoryId,
              active: true,
              version: 1,
            });
          await audit(tx, actor, "capability_skill_request", id, "skill_request_decided", {
            employeeId: request.employeeId,
            state,
            itemId,
            version: body.version + 1,
          });
          return (await requestsFrom(tx, request.employeeId)).find((row) => row.id === id)!;
        },
        true
      );
    },
    requests(username: string): Promise<CapabilitySkillRequest[]> {
      return readDatabaseSnapshot(database, async (tx) => {
        const actor = await actorFrom(tx, username);
        return requestsFrom(tx, actor.employeeId);
      });
    },
    administration(username: string): Promise<CapabilitySkillsAdministration> {
      return readDatabaseSnapshot(database, async (tx) => {
        requireSettings(await actorFrom(tx, username));
        const catalogue = await catalogueFrom(tx);
        return { ...catalogue, requests: await requestsFrom(tx) };
      });
    },
    async requestItem(value: unknown, username: string): Promise<CapabilitySkillRequest> {
      const { categoryId, name, reason } = capabilitySkillInputs.request(value);
      return ownWrite(username, async (tx, actor) => {
        if (categoryId !== null) {
          const [category] = await lockCategories(tx, [categoryId]);
          if (!category!.active)
            throw conflict("item_unavailable", "Select an active category, or no category");
        }
        const [existing] = await tx
          .select({ id: capabilitySkillItems.id })
          .from(capabilitySkillItems)
          .where(eq(capabilitySkillItems.name, name));
        if (existing)
          throw conflict(
            "catalogue_item_exists",
            "This entry already exists in the catalogue; select it there or ask an administrator to reactivate it"
          );
        const [row] = await tx
          .insert(capabilitySkillRequests)
          .values({
            employeeId: actor.employeeId,
            categoryId,
            name,
            reason,
            state: "pending",
            itemId: null,
            supersededByRequestId: null,
            decisionReason: null,
            decidedByEmployeeId: null,
            decidedAt: null,
            version: 1,
          })
          .returning({ id: capabilitySkillRequests.id });
        await audit(tx, actor, "capability_skill_request", row!.id, "skill_requested", {
          employeeId: actor.employeeId,
          categoryId,
          state: "pending",
          version: 1,
        });
        return (await requestsFrom(tx, actor.employeeId)).find(
          (request) => request.id === row!.id
        )!;
      });
    },
    async createCategory(value: unknown, username: string): Promise<CapabilitySkillCategory> {
      const body = capabilitySkillInputs.category(value);
      return ownWrite(
        username,
        async (tx, actor) => {
          const [row] = await tx
            .insert(capabilitySkillCategories)
            .values({
              name: body.name,
              active: true,
              version: 1,
              createdByEmployeeId: actor.employeeId,
            })
            .returning(categoryColumns);
          await audit(tx, actor, "capability_skill_category", row!.id, "skill_category_created", {
            active: true,
            version: 1,
          });
          return row!;
        },
        true
      );
    },
    async updateCategory(
      id: number,
      value: unknown,
      username: string
    ): Promise<CapabilitySkillCategory> {
      positiveInteger(id);
      const body = capabilitySkillInputs.category(value, true);
      const version = positiveInteger(body.version);
      return ownWrite(
        username,
        async (tx, actor) => {
          const [before] = await lockCategories(tx, [id]);
          checkVersion(before!, version);
          const [row] = await tx
            .update(capabilitySkillCategories)
            .set({ name: body.name, active: body.active, version: version + 1, updatedAt: now() })
            .where(
              and(
                eq(capabilitySkillCategories.id, id),
                eq(capabilitySkillCategories.version, version)
              )
            )
            .returning(categoryColumns);
          if (!row) throw conflict("stale_version", "Refresh before saving");
          await audit(tx, actor, "capability_skill_category", id, "skill_category_updated", {
            active: row.active,
            version: row.version,
          });
          return row;
        },
        true
      );
    },
    async createItem(value: unknown, username: string): Promise<CapabilitySkillItem> {
      const body = capabilitySkillInputs.item(value);
      return ownWrite(
        username,
        async (tx, actor) => {
          const [category] = await lockCategories(tx, [body.categoryId]);
          if (!category!.active) throw conflict("item_unavailable", "Select an active category");
          const [row] = await tx
            .insert(capabilitySkillItems)
            .values({
              categoryId: body.categoryId,
              name: body.name,
              description: body.description,
              active: true,
              version: 1,
              createdByEmployeeId: actor.employeeId,
            })
            .returning(itemColumns);
          await audit(tx, actor, "capability_skill_item", row!.id, "skill_item_created", {
            categoryId: row!.categoryId,
            active: true,
            version: 1,
          });
          return row!;
        },
        true
      );
    },
    async updateItem(id: number, value: unknown, username: string): Promise<CapabilitySkillItem> {
      positiveInteger(id);
      const body = capabilitySkillInputs.item(value, true);
      const version = positiveInteger(body.version);
      return ownWrite(
        username,
        async (tx, actor) => {
          const [peek] = await tx
            .select({ categoryId: capabilitySkillItems.categoryId })
            .from(capabilitySkillItems)
            .where(eq(capabilitySkillItems.id, id));
          if (!peek) return invalidInput();
          const categories = await lockCategories(tx, [peek.categoryId, body.categoryId]);
          const [before] = await tx
            .select()
            .from(capabilitySkillItems)
            .where(eq(capabilitySkillItems.id, id))
            .for("update");
          if (!before || before.categoryId !== peek.categoryId)
            throw conflict("catalogue_changed", "Catalogue changed; refresh before trying again");
          checkVersion(before, version);
          if (
            body.active &&
            !categories.find((category) => category.id === body.categoryId)!.active
          )
            throw conflict("item_unavailable", "Select an active category");
          const [row] = await tx
            .update(capabilitySkillItems)
            .set({
              categoryId: body.categoryId,
              name: body.name,
              description: body.description,
              active: body.active,
              version: version + 1,
              updatedAt: now(),
            })
            .where(and(eq(capabilitySkillItems.id, id), eq(capabilitySkillItems.version, version)))
            .returning(itemColumns);
          if (!row) throw conflict("stale_version", "Refresh before saving");
          await audit(tx, actor, "capability_skill_item", id, "skill_item_updated", {
            categoryId: row.categoryId,
            active: row.active,
            version: row.version,
          });
          return row;
        },
        true
      );
    },
    addItem(itemId: number, value: unknown, username: string): Promise<CapabilitySkillsProfile> {
      positiveInteger(itemId);
      const { relationship } = capabilitySkillInputs.entry(value);
      return ownWrite(username, async (tx, actor) => {
        const { item, category } = await lockItem(tx, itemId);
        const [existing] = await tx
          .select({
            id: capabilityEmployeeSkills.id,
            relationship: capabilityEmployeeSkills.relationship,
          })
          .from(capabilityEmployeeSkills)
          .where(
            and(
              eq(capabilityEmployeeSkills.employeeId, actor.employeeId),
              eq(capabilityEmployeeSkills.itemId, itemId)
            )
          )
          .for("update");
        if (existing && existing.relationship !== relationship)
          throw conflict("skill_relationship_conflict", "This skill is already in your other list");
        if (!existing) {
          requireAvailable(item, category);
          const [entry] = await tx
            .insert(capabilityEmployeeSkills)
            .values({ employeeId: actor.employeeId, itemId, relationship })
            .returning({ id: capabilityEmployeeSkills.id });
          await audit(tx, actor, "capability_skill_profile", actor.employeeId, "skill_added", {
            employeeId: actor.employeeId,
            itemId,
            relationship,
            entryId: entry!.id,
          });
        }
        return profileFrom(tx, actor.employeeId, actor);
      });
    },

    removeEntry(entryId: number, username: string): Promise<CapabilitySkillsProfile> {
      positiveInteger(entryId);
      return ownWrite(username, async (tx, actor) => {
        const predicate = and(
          eq(capabilityEmployeeSkills.id, entryId),
          eq(capabilityEmployeeSkills.employeeId, actor.employeeId)
        );
        const [peek] = await tx
          .select({ itemId: capabilityEmployeeSkills.itemId })
          .from(capabilityEmployeeSkills)
          .where(predicate);
        if (!peek) throw notFound();
        await lockItem(tx, peek.itemId);
        const [entry] = await tx
          .select()
          .from(capabilityEmployeeSkills)
          .where(predicate)
          .for("update");
        if (!entry || entry.itemId !== peek.itemId) throw notFound();
        await tx.delete(capabilityEmployeeSkills).where(predicate);
        await audit(tx, actor, "capability_skill_profile", actor.employeeId, "skill_removed", {
          employeeId: actor.employeeId,
          itemId: entry.itemId,
          entryId,
        });
        return profileFrom(tx, actor.employeeId, actor);
      });
    },
    people(username: string): Promise<CapabilitySkillsPerson[]> {
      return readDatabaseSnapshot(database, async (tx) => {
        const actor = await actorFrom(tx, username);
        const people = await scopedPeople(tx, actor);
        if (!people.length) return [];
        const links = await tx
          .select({
            employeeId: capabilityEmployeeSkills.employeeId,
            itemId: capabilityEmployeeSkills.itemId,
            relationship: capabilityEmployeeSkills.relationship,
          })
          .from(capabilityEmployeeSkills)
          .where(
            inArray(
              capabilityEmployeeSkills.employeeId,
              people.map((person) => person.id)
            )
          )
          .orderBy(asc(capabilityEmployeeSkills.itemId));
        return people.map((person) => ({
          id: person.id,
          name: fullName(person),
          entries: links
            .filter((row) => row.employeeId === person.id)
            .map((row) => ({ itemId: row.itemId, relationship: row.relationship })),
        }));
      });
    },
    profile(employeeId: number, username: string): Promise<CapabilitySkillsProfile> {
      positiveInteger(employeeId);
      return readDatabaseSnapshot(database, async (tx) => {
        const actor = await actorFrom(tx, username);
        const person = (await scopedPeople(tx, actor)).find((row) => row.id === employeeId);
        if (!person) throw notFound();
        return profileFrom(tx, employeeId, actor, person);
      });
    },
    catalogue(username: string): Promise<CapabilitySkillsCatalogue> {
      return readDatabaseSnapshot(database, async (tx) => {
        await actorFrom(tx, username);
        return catalogueFrom(tx);
      });
    },
  };
}

export const capabilitySkillInputs = {
  request(value: unknown) {
    const body = inputObject(value, ["categoryId", "name", "reason"]);
    return {
      categoryId: body.categoryId === null ? null : positiveInteger(body.categoryId),
      name: plainText(body.name, 150, true),
      reason: body.reason === undefined ? "" : plainText(body.reason, 4000),
    };
  },
  entry(value: unknown): { relationship: CapabilitySkillRelationship } {
    const body = inputObject(value, ["relationship"]);
    const relationship = capabilitySkillRelationships.find(
      (candidate) => candidate === body.relationship
    );
    return { relationship: relationship ?? invalidInput() };
  },
  decision(value: unknown): CapabilitySkillRequestDecision {
    const body = inputObject(value, [
      "version",
      "decision",
      "decisionReason",
      "itemId",
      "categoryId",
      "name",
      "description",
    ]);
    const version = positiveInteger(body.version);
    if (body.decision === "reject") {
      inputObject(value, ["version", "decision", "decisionReason"]);
      return {
        version,
        decision: "reject",
        decisionReason: plainText(body.decisionReason, 4000, true),
      };
    }
    if (body.decision !== "approve") return invalidInput();
    const decisionReason =
      body.decisionReason === undefined ? "" : plainText(body.decisionReason, 4000);
    if (body.itemId !== null) {
      inputObject(value, ["version", "decision", "decisionReason", "itemId"]);
      return { version, decision: "approve", decisionReason, itemId: positiveInteger(body.itemId) };
    }
    return {
      version,
      decision: "approve",
      decisionReason,
      itemId: null,
      categoryId: positiveInteger(body.categoryId),
      name: plainText(body.name, 150, true),
      description: plainText(body.description, 4000),
    };
  },
  item(value: unknown, editing = false) {
    const body = inputObject(value, [
      "categoryId",
      "name",
      "description",
      "active",
      ...(editing ? ["version"] : []),
    ]);
    const categoryId = positiveInteger(body.categoryId);
    const name = plainText(body.name, 150, true);
    const description = plainText(body.description, 4000);
    if (typeof body.active !== "boolean" || (!editing && body.active !== true))
      return invalidInput();
    return {
      categoryId,
      name,
      description,
      active: body.active,
      ...(editing ? { version: positiveInteger(body.version) } : {}),
    };
  },
  category(value: unknown, editing = false) {
    const body = inputObject(value, editing ? ["name", "active", "version"] : ["name", "active"]);
    const name = plainText(body.name, 150, true);
    if (typeof body.active !== "boolean" || (!editing && body.active !== true))
      return invalidInput();
    const active = body.active;
    return { name, active, ...(editing ? { version: positiveInteger(body.version) } : {}) };
  },
};

export interface CapabilitySkillsStore {
  catalogue(username: string): Promise<CapabilitySkillsCatalogue>;
  people(username: string): Promise<CapabilitySkillsPerson[]>;
  profile(employeeId: number, username: string): Promise<CapabilitySkillsProfile>;
  addItem(itemId: number, value: unknown, username: string): Promise<CapabilitySkillsProfile>;

  removeEntry(entryId: number, username: string): Promise<CapabilitySkillsProfile>;
  requests(username: string): Promise<CapabilitySkillRequest[]>;
  requestItem(value: unknown, username: string): Promise<CapabilitySkillRequest>;
  administration(username: string): Promise<CapabilitySkillsAdministration>;
  createCategory(value: unknown, username: string): Promise<CapabilitySkillCategory>;
  updateCategory(id: number, value: unknown, username: string): Promise<CapabilitySkillCategory>;
  createItem(value: unknown, username: string): Promise<CapabilitySkillItem>;
  updateItem(id: number, value: unknown, username: string): Promise<CapabilitySkillItem>;
  decideRequest(id: number, value: unknown, username: string): Promise<CapabilitySkillRequest>;
}
