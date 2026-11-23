import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { createPostgresqlFixture } from "../../__tests__/fixtures/postgresqlFixture.js";
import {
  createInstallationStore,
  installationSchemaMetadata,
  installationSchemaObjects,
} from "../store.js";

const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!explicit)("owned PostgreSQL target and account refusal", () => {
  it("refuses a disabled foreign subscription without connecting to any publisher", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    try {
      await fixture.pool.query(
        "CREATE SUBSCRIPTION unrelated CONNECTION 'host=127.0.0.1 port=1 dbname=synthetic user=synthetic' PUBLICATION unrelated WITH (connect=false, enabled=false, create_slot=false, slot_name=NONE)"
      );
      const store = createInstallationStore(fixture.pool);
      expect(await store.status()).toMatchObject({ state: "blocked" });
      await expect(store.diagnose()).rejects.toMatchObject({ code: "schema_blocked" });
    } finally {
      try {
        await fixture.pool.query("DROP SUBSCRIPTION IF EXISTS unrelated");
      } finally {
        await fixture.close();
      }
    }
  }, 30_000);
  it.each([
    [
      "table",
      "CREATE TABLE public.unrelated (id integer PRIMARY KEY); INSERT INTO public.unrelated VALUES (7)",
    ],
    ["view", "CREATE VIEW public.unrelated AS SELECT 7 AS id"],
    ["routine", "CREATE FUNCTION public.unrelated() RETURNS integer LANGUAGE sql AS 'SELECT 7'"],
    ["enum", "CREATE TYPE public.unrelated AS ENUM ('foreign')"],
    ["domain", "CREATE DOMAIN public.unrelated AS integer CHECK (VALUE>0)"],
    ["schema", "CREATE SCHEMA unrelated"],
    ["collation", 'CREATE COLLATION public.unrelated FROM "C"'],
    ["extension", "CREATE EXTENSION hstore WITH SCHEMA pg_catalog"],
  ])(
    "refuses a nonempty unowned %s before diagnostics, initialization or migration can write",
    async (_kind, sql) => {
      const fixture = await createPostgresqlFixture(explicit!);
      try {
        await fixture.pool.query(sql);
        const client = await fixture.pool.connect();
        try {
          const before = {
            metadata: await installationSchemaMetadata(client, fixture.database),
            objects: await installationSchemaObjects(client, fixture.database),
          };
          const store = createInstallationStore(fixture.pool);
          expect(await store.status()).toMatchObject({ state: "blocked" });
          await expect(store.diagnose()).rejects.toMatchObject({ code: "schema_blocked" });
          await expect(
            store.initialize({
              organisationName: "Not adopted",
              timeZone: "UTC",
              confirmSchema: fixture.database,
            })
          ).rejects.toMatchObject({ code: "schema_blocked" });
          await expect(store.upgradeExisting()).rejects.toMatchObject({ code: "schema_blocked" });
          expect({
            metadata: await installationSchemaMetadata(client, fixture.database),
            objects: await installationSchemaObjects(client, fixture.database),
          }).toEqual(before);
          if (_kind === "table")
            expect((await fixture.pool.query("SELECT * FROM public.unrelated")).rows).toEqual([
              { id: 7 },
            ]);
        } finally {
          client.release();
        }
      } finally {
        await fixture.close();
      }
    },
    30_000
  );
  it.each([
    ["missing column", "ALTER TABLE public.employees DROP COLUMN email"],
    ["changed default", "ALTER TABLE public.employees ALTER COLUMN disabled SET DEFAULT true"],
    ["extra column", "ALTER TABLE public.employees ADD COLUMN unexpected integer"],
    [
      "generated expression removed",
      'ALTER TABLE public.competency_framework_versions ALTER COLUMN "draftKey" DROP EXPRESSION',
    ],
    [
      "missing CHECK",
      "ALTER TABLE public.installation_control DROP CONSTRAINT installation_control_singleton",
    ],
    [
      "changed identity collation",
      'ALTER TABLE public.employees ALTER COLUMN namecode TYPE varchar(100) COLLATE "C"',
    ],
    ["unknown ledger hash", "UPDATE public.__drizzle_migrations SET hash=repeat('0',64)"],
    ["ahead ledger timestamp", "UPDATE public.__drizzle_migrations SET created_at=created_at+1"],
    ["missing ledger prefix", "DELETE FROM public.__drizzle_migrations"],
    ["missing ledger", "DROP TABLE public.__drizzle_migrations"],
    [
      "MySQL legacy marker",
      'UPDATE public.installation_control SET phase=\'legacy\',"baselineHash"=\'legacy\',"baselineWhen"=1794794236809,"nextStep"=0,"completedAt"=CURRENT_TIMESTAMP',
    ],
  ])(
    "fails closed on %s without changing the drifted PostgreSQL target",
    async (_kind, sql) => {
      const fixture = await createPostgresqlFixture(explicit!);
      try {
        const store = createInstallationStore(fixture.pool);
        await store.initialize({
          organisationName: "Drift Synthetic",
          timeZone: "UTC",
          confirmSchema: fixture.database,
        });
        await fixture.pool.query(sql);
        const client = await fixture.pool.connect();
        try {
          const before = await installationSchemaMetadata(client, fixture.database);
          const marker = (await fixture.pool.query("SELECT * FROM public.installation_control"))
            .rows;
          expect(await store.status()).toMatchObject({ state: "blocked" });
          await expect(store.upgradeExisting()).rejects.toMatchObject({ code: "schema_blocked" });
          await expect(
            store.initialize({
              organisationName: "Not recovered",
              timeZone: "UTC",
              confirmSchema: fixture.database,
            })
          ).rejects.toMatchObject({ code: "schema_blocked" });
          expect(await installationSchemaMetadata(client, fixture.database)).toEqual(before);
          expect(
            (await fixture.pool.query("SELECT * FROM public.installation_control")).rows
          ).toEqual(marker);
          expect((await fixture.pool.query("SELECT * FROM public.employees")).rows).toEqual([]);
        } finally {
          client.release();
        }
      } finally {
        await fixture.close();
      }
    },
    30_000
  );
  it("installs and completes through one ordinary schema-scoped owning role without superuser privileges", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    const role = `nlistly_${randomUUID().replaceAll("-", "")}`;
    let restricted: Pool | undefined;
    try {
      await fixture.pool.query(
        `CREATE ROLE "${role}" LOGIN; GRANT USAGE,CREATE ON SCHEMA public TO "${role}"`
      );
      const url = new URL(fixture.url);
      url.username = role;
      restricted = new Pool({ connectionString: url.toString(), max: 2 });
      const store = createInstallationStore(restricted);
      expect(await store.diagnose()).toMatchObject({
        schema: fixture.database,
        privileges: "verified",
      });
      await store.initialize({
        organisationName: "Scoped Synthetic",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      expect(await store.status()).toEqual({ state: "setup", stage: "administrator" });
      await store.complete({
        username: "Canonical",
        firstName: "Scoped",
        lastName: "Administrator",
      });
      expect(await createInstallationStore(restricted).status()).toEqual({ state: "ready" });
      expect(
        (await fixture.pool.query('SELECT namecode,"securityRole" FROM public.employees')).rows
      ).toEqual([{ namecode: "Canonical", securityRole: "admin" }]);
    } finally {
      await restricted?.end();
      await fixture.pool.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
      await fixture.close();
    }
  }, 30_000);
  it("refuses to promote an initial administrator when any employee already exists", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    try {
      const store = createInstallationStore(fixture.pool);
      await store.initialize({
        organisationName: "Existing Employee Synthetic",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      await fixture.pool.query(
        `INSERT INTO public.employees (namecode,"firstName","lastName","orgUnitId") VALUES ('Existing','Ordinary','Employee',1)`
      );
      const before = (await fixture.pool.query("SELECT * FROM public.employees")).rows;
      await expect(
        store.complete({ username: "Attacker", firstName: "Not", lastName: "Promoted" })
      ).rejects.toMatchObject({ code: "schema_blocked" });
      expect((await fixture.pool.query("SELECT * FROM public.employees")).rows).toEqual(before);
      expect(before[0]!.securityRole).toBeNull();
      expect((await fixture.pool.query("SELECT * FROM public.audit_events")).rows).toEqual([]);
      expect(
        (
          await fixture.pool.query(
            'SELECT phase,"firstAdminEmployeeId","completedAt" FROM public.installation_control'
          )
        ).rows
      ).toEqual([{ phase: "administrator", firstAdminEmployeeId: null, completedAt: null }]);
    } finally {
      await fixture.close();
    }
  }, 30_000);
  it("sees foreign tables and routines hidden from information_schema under a restricted account", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    const role = `nlistly_${randomUUID().replaceAll("-", "")}`;
    let restricted: Pool | undefined;
    try {
      await fixture.pool
        .query(`CREATE TABLE public.foreign_hidden (id integer); INSERT INTO public.foreign_hidden VALUES (7);
        CREATE FUNCTION public.foreign_hidden() RETURNS integer LANGUAGE sql AS 'SELECT 7'; REVOKE ALL ON FUNCTION public.foreign_hidden() FROM PUBLIC;
        CREATE ROLE "${role}" LOGIN; GRANT USAGE,CREATE ON SCHEMA public TO "${role}"`);
      const url = new URL(fixture.url);
      url.username = role;
      restricted = new Pool({ connectionString: url.toString(), max: 2 });
      expect(
        (
          await restricted.query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema='public'"
          )
        ).rows
      ).toEqual([]);
      expect(
        (
          await restricted.query(
            "SELECT routine_name FROM information_schema.routines WHERE routine_schema='public'"
          )
        ).rows
      ).toEqual([]);
      const store = createInstallationStore(restricted);
      expect(await store.status()).toMatchObject({ state: "blocked" });
      await expect(store.diagnose()).rejects.toMatchObject({ code: "schema_blocked" });
      await expect(store.upgradeExisting()).rejects.toMatchObject({ code: "schema_blocked" });
      expect((await fixture.pool.query("SELECT * FROM public.foreign_hidden")).rows).toEqual([
        { id: 7 },
      ]);
    } finally {
      await restricted?.end();
      await fixture.pool.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
      await fixture.close();
    }
  }, 30_000);
  it("does not report runtime privileges verified when public CREATE hides no ownership of existing application tables", async () => {
    const fixture = await createPostgresqlFixture(explicit!);
    const role = `nlistly_${randomUUID().replaceAll("-", "")}`;
    let restricted: Pool | undefined;
    try {
      await createInstallationStore(fixture.pool).initialize({
        organisationName: "Restricted Synthetic",
        timeZone: "UTC",
        confirmSchema: fixture.database,
      });
      await fixture.pool.query(
        `CREATE ROLE "${role}" LOGIN; GRANT USAGE,CREATE ON SCHEMA public TO "${role}"; GRANT SELECT ON public.installation_control,public.__drizzle_migrations TO "${role}"`
      );
      const url = new URL(fixture.url);
      url.username = role;
      restricted = new Pool({ connectionString: url.toString(), max: 2 });
      await expect(restricted.query("SELECT * FROM public.employees")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(createInstallationStore(restricted).diagnose()).rejects.toMatchObject({
        code: "database_privileges",
      });
      expect(await createInstallationStore(restricted).status()).toMatchObject({
        state: "blocked",
      });
      expect(
        (await fixture.pool.query("SELECT count(*)::int AS count FROM public.employees")).rows
      ).toEqual([{ count: 0 }]);
    } finally {
      await restricted?.end();
      await fixture.pool.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
      await fixture.close();
    }
  }, 30_000);
});
