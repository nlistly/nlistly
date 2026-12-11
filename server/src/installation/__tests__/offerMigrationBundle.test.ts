import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";

const directory = fileURLToPath(new URL("../../../drizzle-postgresql/", import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
describe("native offer and induction migration chain", () => {
  it("retains the offer migration and links the induction snapshot after the immutable baseline", () => {
    const journal = readJson(join(directory, "meta/_journal.json"));
    expect(journal.entries.map((entry: { tag: string }) => entry.tag)).toEqual([
      "0000_baseline",
      "0001_offer_workflow",
      "0002_induction_management",
      "0003_graduate_management",
      "0004_graduate_rotation_placement",
      "0005_graduate_department_templates",
      "0006_specialist_access",
      "0007_mobility_coordinator_departments",
    ]);
    expect(
      readdirSync(directory)
        .filter((name) => name.endsWith(".sql"))
        .sort()
    ).toEqual([
      "0000_baseline.sql",
      "0001_offer_workflow.sql",
      "0002_induction_management.sql",
      "0003_graduate_management.sql",
      "0004_graduate_rotation_placement.sql",
      "0005_graduate_department_templates.sql",
      "0006_specialist_access.sql",
      "0007_mobility_coordinator_departments.sql",
    ]);
    expect(
      readdirSync(join(directory, "meta"))
        .filter((name) => name.endsWith("_snapshot.json"))
        .sort()
    ).toEqual([
      "0000_snapshot.json",
      "0001_snapshot.json",
      "0002_snapshot.json",
      "0003_snapshot.json",
      "0004_snapshot.json",
      "0005_snapshot.json",
      "0006_snapshot.json",
      "0007_snapshot.json",
    ]);
    const access = readJson(join(directory, "meta/0006_snapshot.json"));
    const mobility = readJson(join(directory, "meta/0007_snapshot.json"));
    expect(mobility.prevId).toBe(access.id);
    const { "public.capability_mobility_coordinator_departments": departments, ...existing } =
      mobility.tables;
    expect(departments).toBeDefined();
    expect(existing).toEqual(access.tables);
    const baseline = readJson(join(directory, "meta/0000_snapshot.json"));
    const offer = readJson(join(directory, "meta/0001_snapshot.json"));
    const induction = readJson(join(directory, "meta/0002_snapshot.json"));
    const graduates = readJson(join(directory, "meta/0003_snapshot.json"));
    const placement = readJson(join(directory, "meta/0004_snapshot.json"));
    expect(placement.prevId).toBe(graduates.id);
    const scoped = readJson(join(directory, "meta/0005_snapshot.json"));
    expect(scoped.prevId).toBe(placement.id);
    expect(Object.keys(scoped.tables)).toEqual(Object.keys(placement.tables));
    for (const table of Object.keys(placement.tables)) {
      if (!["public.graduates", "public.graduate_templates"].includes(table))
        expect(scoped.tables[table]).toEqual(placement.tables[table]);
    }
    expect(scoped.tables["public.graduates"].columns.programmeOrgUnitId.notNull).toBe(true);
    expect(
      scoped.tables["public.graduate_templates"].indexes.graduate_active_template_department
    ).toMatchObject({ isUnique: true, where: expect.stringContaining("enabled") });

    expect(Object.keys(placement.tables)).toEqual(Object.keys(graduates.tables));
    const { "public.graduate_rotations": rotation, ...unchanged } = placement.tables;
    const { "public.graduate_rotations": oldRotation, ...previous } = graduates.tables;
    expect(unchanged).toEqual(previous);
    expect(rotation.indexes).toEqual(oldRotation.indexes);
    expect(rotation.foreignKeys).toEqual(oldRotation.foreignKeys);
    expect(rotation.checkConstraints).toHaveProperty("graduate_rotation_placement");
    expect(graduates.prevId).toBe(induction.id);
    // Forward-only graduate storage is deliberately not an installer metadata exception.
    const priorTables = Object.keys(induction.tables);
    expect(Object.fromEntries(priorTables.map((key) => [key, graduates.tables[key]]))).toEqual(
      induction.tables
    );
    expect(
      Object.keys(graduates.tables)
        .filter((key) => !priorTables.includes(key))
        .sort()
    ).toEqual([
      "public.graduate_rars",
      "public.graduate_reviews",
      "public.graduate_rotations",
      "public.graduate_templates",
      "public.graduates",
    ]);
    expect(offer.prevId).toBe(baseline.id);
    expect(induction.prevId).toBe(offer.id);
    expect(induction.tables).toHaveProperty("public.induction_members");
    expect(
      induction.tables["public.push_subscriptions"].checkConstraints.push_subscription_events.value
    ).toContain("induction_work");
    expect(offer.tables["public.offer_events"].checkConstraints).toHaveProperty(
      "offer_events_unsigned"
    );
    expect(offer.tables["public.offer_reads"].checkConstraints).toHaveProperty(
      "offer_reads_unsigned"
    );
    expect(
      offer.tables["public.push_subscriptions"].checkConstraints.push_subscription_events.value
    ).toContain("offer_updates");
  });
  it("binds the approved constraint metadata to the consolidated migration's exact timestamp and checksum", () => {
    const files = readMigrationFiles({ migrationsFolder: directory });
    expect(files).toHaveLength(8);
    const compatibility = readJson(
      fileURLToPath(
        new URL("../../../installation/offer-schema-compatibility.json", import.meta.url)
      )
    );
    expect(compatibility.migrations).toHaveLength(1);
    expect(compatibility.migrations[0]).toMatchObject({
      when: files[1]!.folderMillis,
      hash: files[1]!.hash,
    });
    const induction = readJson(
      fileURLToPath(
        new URL("../../../installation/induction-schema-compatibility.json", import.meta.url)
      )
    );
    expect(induction.migrations).toHaveLength(1);
    expect(induction.migrations[0]).toMatchObject({
      when: files[2]!.folderMillis,
      hash: files[2]!.hash,
    });
    const access = readJson(
      fileURLToPath(
        new URL("../../../installation/access-schema-compatibility.json", import.meta.url)
      )
    );
    expect(access.migrations).toHaveLength(1);
    expect(access.migrations[0]).toMatchObject({
      when: files[6]!.folderMillis,
      hash: files[6]!.hash,
    });
    const snapshot = readJson(join(directory, "meta/0006_snapshot.json"));
    expect(snapshot.prevId).toBe(readJson(join(directory, "meta/0005_snapshot.json")).id);
    expect(snapshot.tables["public.employees"].columns.specialistAssignments).toMatchObject({
      type: "jsonb",
      notNull: true,
    });
  });
});
