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
    ]);
    expect(
      readdirSync(directory)
        .filter((name) => name.endsWith(".sql"))
        .sort()
    ).toEqual([
      "0000_baseline.sql",
      "0001_offer_workflow.sql",
      "0002_induction_management.sql",
    ]);
    expect(
      readdirSync(join(directory, "meta"))
        .filter((name) => name.endsWith("_snapshot.json"))
        .sort()
    ).toEqual([
      "0000_snapshot.json",
      "0001_snapshot.json",
      "0002_snapshot.json",
    ]);
    const baseline = readJson(join(directory, "meta/0000_snapshot.json"));
    const offer = readJson(join(directory, "meta/0001_snapshot.json"));
    const induction = readJson(join(directory, "meta/0002_snapshot.json"));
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
    expect(files).toHaveLength(3);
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
  });
});
