import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { QueryResultRow } from "pg";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createAdminStore } from "../../settings/admin.js";
import { createRarStore } from "../rars.js";
import { createHomeActionStore } from "../homeActions.js";
import { withOperationalScope } from "../../scope/operationalScope.js";
import * as s from "../../schema.js";

const target = vi.hoisted(() => ({
  db: undefined as unknown as typeof import("../../index.js").db,
}));
vi.mock("../../index.js", () => ({
  get db() {
    return target.db;
  },
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const migrationsFolder = fileURLToPath(new URL("../../../../drizzle-postgresql", import.meta.url));

describe.skipIf(!url)("RAR status colours on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let original: QueryResultRow[];
  let employeeId: number;
  const readAsAdmin = <T>(action: () => T) =>
    withOperationalScope(
      {
        actorEmployeeId: employeeId,
        isAdministrator: true,
        orgUnitIds: [],
        employeeIds: [employeeId],
      },
      action
    );
  const insert = async (query: PromiseLike<Array<{ id: number }>>) => (await query)[0]!.id;

  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    target.db = f.database;
    expect((await f.pool.query("SELECT * FROM rar_statuses")).rows).toEqual([]);
    await f.pool.query(
      "INSERT INTO rar_statuses (name,\"sortOrder\",stage) VALUES ('Planned',10,'start'),('Created',20,'in_progress'),('Approved',30,'in_progress'),('Advertised',40,'in_progress'),('Interviewing',50,'in_progress'),('Offer made',60,'in_progress'),('Complete',70,'end'),('Custom status',80,'in_progress')"
    );
    original = (await f.pool.query("SELECT * FROM rar_statuses ORDER BY id")).rows;
    await migrate(f.database, { migrationsFolder });
    employeeId = await insert(
      f.database
        .insert(s.employees)
        .values({
          namecode: "status-admin",
          firstName: "Synthetic",
          lastName: "Admin",
          securityRole: "admin",
        })
        .returning()
    );
  }, 120000);
  afterAll(async () => {
    await f?.cleanup();
  });

  it("defaults fresh status colours to neutral and preserves every field on a migration repeat", async () => {
    const { rows } = await f.pool.query("SELECT * FROM rar_statuses ORDER BY id");
    expect(rows).toEqual(original);
    expect(rows.every((row) => row.color === "#9e9e9e")).toBe(true);
    const { rows: columns } = await f.pool.query(
      "SELECT data_type,character_maximum_length,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='rar_statuses' AND column_name='color'"
    );
    expect(columns[0]).toMatchObject({
      data_type: "character varying",
      character_maximum_length: 7,
      is_nullable: "NO",
      column_default: "'#9e9e9e'::character varying",
    });
  });
  it("persists create/edit colours and exposes them in admin, options, RAR and Home queue reads", async () => {
    const db = f.database,
      admin = createAdminStore(db),
      rars = createRarStore(db);
    const status = (await admin.createStatus(
      { name: "Synthetic custom", sortOrder: 90, stage: "in_progress", color: "#ab12ef" },
      "status-admin"
    )) as typeof s.rarStatuses.$inferSelect;
    expect(status.color).toBe("#ab12ef");
    expect(
      (
        (await readAsAdmin(() => admin.list())) as {
          statuses: Array<{ id: number; color: string }>;
        }
      ).statuses.find((row) => row.id === status.id)?.color
    ).toBe("#ab12ef");
    expect((await rars.options()).statuses.find((row) => row.id === status.id)?.color).toBe(
      "#ab12ef"
    );
    const band = await insert(db.insert(s.payBands).values({ name: "Synthetic band" }).returning());
    const discipline = await insert(
      db.insert(s.disciplines).values({ name: "Synthetic discipline" }).returning()
    );
    const competency = await insert(
      db
        .insert(s.competencies)
        .values({ name: "Synthetic competency", disciplineId: discipline })
        .returning()
    );
    const role = await insert(
      db
        .insert(s.roles)
        .values({
          name: "Synthetic role",
          title: "Synthetic",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    const location = await insert(
      db.insert(s.locations).values({ name: "Synthetic location" }).returning()
    );
    const rar = await insert(
      db
        .insert(s.rars)
        .values({
          link: "RAR-synthetic",
          quantity: 1,
          roleId: role,
          locationId: location,
          statusId: status.id,
          createdByEmployeeId: employeeId,
        })
        .returning()
    );
    const profile = await insert(
      db
        .insert(s.applicantProfiles)
        .values({ firstName: "Synthetic", lastName: "Candidate" })
        .returning()
    );
    const [state] = await db
      .select()
      .from(s.workflowStates)
      .where(eq(s.workflowStates.section, "entry"))
      .limit(1);
    await db
      .insert(s.rarApplicants)
      .values({ rarId: rar, applicantProfileId: profile, workflowStateId: state!.id });
    const readChips = async (color: string) => {
      expect(
        ((await readAsAdmin(() => rars.list())) as Array<{ id: number; statusColor: string }>).find(
          (row) => row.id === rar
        )?.statusColor
      ).toBe(color);
      const queue = await readAsAdmin(() =>
        createHomeActionStore().items("screen-cvs", employeeId)
      );
      expect(queue.kind).toBe("applicant");
      expect(queue.items).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: rar, statusColor: color })])
      );
    };
    await readChips("#ab12ef");
    const changed = (await admin.updateStatus(
      status.id,
      { name: "Renamed freely", sortOrder: 90, stage: "in_progress", color: "#112233" },
      "status-admin"
    )) as typeof s.rarStatuses.$inferSelect;
    expect(changed.color).toBe("#112233");
    await readChips("#112233");
    await admin.updateStatus(
      status.id,
      { name: "Legacy rename", sortOrder: 90, stage: "in_progress" },
      "status-admin"
    );
    await readChips("#112233");
    const defaults = (await admin.createStatus(
      { name: "Legacy create", sortOrder: 100, stage: "in_progress" },
      "status-admin"
    )) as typeof s.rarStatuses.$inferSelect;
    expect(defaults.color).toBe("#9e9e9e");
  });
  it("does not overwrite an edited colour when the recorded migrator runs again", async () => {
    await f.pool.query("UPDATE rar_statuses SET color='#123456' WHERE name='Complete'");
    const { rows: before } = await f.pool.query(
      "SELECT * FROM drizzle.__drizzle_migrations ORDER BY id"
    );
    await migrate(f.database, { migrationsFolder });
    const { rows: after } = await f.pool.query(
      "SELECT * FROM drizzle.__drizzle_migrations ORDER BY id"
    );
    expect(after).toEqual(before);
    const { rows } = await f.pool.query("SELECT color FROM rar_statuses WHERE name='Complete'");
    expect(rows[0]!.color).toBe("#123456");
  });
});
