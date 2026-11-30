import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";

const directory = fileURLToPath(new URL("../../../drizzle-postgresql/", import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
describe("unreleased offer migration bundle", () => {
  it("contains one offer SQL migration and one linked final snapshot after the immutable baseline", () => {
    const journal = readJson(join(directory, "meta/_journal.json"));
    expect(journal.entries.map((entry: { tag: string }) => entry.tag)).toEqual([
      "0000_baseline",
      "0001_offer_workflow",
    ]);
    expect(
      readdirSync(directory)
        .filter((name) => name.endsWith(".sql"))
        .sort()
    ).toEqual(["0000_baseline.sql", "0001_offer_workflow.sql"]);
    expect(
      readdirSync(join(directory, "meta"))
        .filter((name) => name.endsWith("_snapshot.json"))
        .sort()
    ).toEqual(["0000_snapshot.json", "0001_snapshot.json"]);
    const baseline = readJson(join(directory, "meta/0000_snapshot.json"));
    const offer = readJson(join(directory, "meta/0001_snapshot.json"));
    expect(offer.prevId).toBe(baseline.id);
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
    expect(files).toHaveLength(2);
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
  });
});
