import type { Pool, PoolClient as PoolConnection, QueryConfig } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { readMigrationFiles, type MigrationMeta } from "drizzle-orm/migrator";

export type InstallationState = {
  state: "setup" | "ready" | "blocked" | "unavailable";
  stage?: "database" | "schema" | "administrator";
  message?: string;
};
export type InstallationDatabaseReport = {
  schema: string;
  account: string;
  version: string;
  privileges: "verified";
};
export type InitialAdministrator = {
  username: string;
  firstName: string;
  lastName: string;
  email?: string | null;
};
export class InstallationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "InstallationError";
  }
}
const unavailable = () =>
  new InstallationError(503, "database_unavailable", "Database is unavailable.");
const invalid = () => new InstallationError(400, "invalid_input", "Installation input is invalid.");
const blocked = () =>
  new InstallationError(
    409,
    "schema_blocked",
    "Setup cannot verify this database as a safe fresh or supported existing Nlistly installation. Check that DATABASE_HOST and DATABASE_NAME (or DATABASE_URL) select the intended database. If they do, take a backup and have the deployment operator compare its installation_control marker, migration history and schema with the documented upgrade/recovery procedure. Do not drop tables or reset installation metadata to bypass this check."
  );

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;

type Row = Record<string, unknown>;
const retired = new WeakSet<PoolConnection>();
function retire(connection: PoolConnection) {
  if (!retired.has(connection)) {
    retired.add(connection);
    connection.release(true);
  }
}
async function retireTimedOut<T>(connection: PoolConnection, query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    if (code === "ETIMEDOUT" || (error instanceof Error && error.message === "Query read timeout"))
      retire(connection);
    throw error;
  }
}
async function rows(
  connection: PoolConnection,
  sql: string,
  values: unknown[] = []
): Promise<Row[]> {
  const config: QueryConfig & { query_timeout: number } = {
    text: sql,
    values,
    query_timeout: 15_000,
  };
  const result = await retireTimedOut(connection, () => connection.query(config));
  return result.rows as Row[];
}
async function acquire(pool: Pool): Promise<PoolConnection> {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const acquisition = pool.connect().then((connection) => {
    if (expired) {
      connection.release();
      throw unavailable();
    }
    return connection;
  });
  try {
    return await Promise.race([
      acquisition,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(unavailable());
        }, 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function validText(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    value.length > 0 &&
    value.length <= maximum &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}
function validateWizard(input: {
  organisationName: string;
  timeZone: string;
  confirmSchema: string;
}) {
  if (
    !validText(input.organisationName, 150) ||
    !validText(input.timeZone, 64) ||
    !validText(input.confirmSchema, 64)
  )
    throw invalid();
  try {
    new Intl.DateTimeFormat("en", { timeZone: input.timeZone }).format();
  } catch {
    throw invalid();
  }
}
function validateAdministrator(input: InitialAdministrator) {
  if (
    !validText(input.username, 100) ||
    !validText(input.firstName, 100) ||
    !validText(input.lastName, 100) ||
    (input.email != null &&
      (!validText(input.email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(input.email)))
  )
    throw invalid();
}

async function databaseInfo(connection: PoolConnection) {
  const [row] = await rows(
    connection,
    `SELECT current_database() AS "schemaName", current_user AS account,
    current_setting('server_version') AS version, current_setting('server_version_num') AS "versionNumber"`
  );
  if (row && (row.schemaName === null || row.schemaName === ""))
    throw new InstallationError(
      409,
      "database_schema_missing",
      "PostgreSQL connected, but no database is selected. Set DATABASE_NAME (or the database name in DATABASE_URL), restart the API/container, then retry Check connection and privileges."
    );
  if (
    !row ||
    typeof row.schemaName !== "string" ||
    !row.schemaName ||
    typeof row.account !== "string" ||
    typeof row.version !== "string"
  )
    throw blocked();
  if (!/^18(?:\.|$)/u.test(row.version) || !/^18\d{4}$/u.test(String(row.versionNumber)))
    throw new InstallationError(
      409,
      "unsupported_database",
      "PostgreSQL 18 is required. Check DATABASE_HOST and DATABASE_NAME (or DATABASE_URL) and restart the API/container after configuration changes."
    );
  return { schema: row.schemaName, account: row.account, version: row.version };
}
async function objects(connection: PoolConnection, _schema: string) {
  return rows(
    connection,
    `SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS type
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    UNION ALL SELECT n.nspname, p.proname, 'routine' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    UNION ALL SELECT n.nspname, t.typname, 'type' FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND t.typtype <> 'c'
    UNION ALL SELECT n.nspname, c.collname, 'collation' FROM pg_catalog.pg_collation c JOIN pg_catalog.pg_namespace n ON n.oid=c.collnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    UNION ALL SELECT n.nspname, pg_catalog.pg_describe_object(d.classid,d.objid,d.objsubid), d.classid::regclass::text
    FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_namespace n ON d.refclassid='pg_catalog.pg_namespace'::regclass AND d.refobjid=n.oid
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND d.classid NOT IN ('pg_catalog.pg_class'::regclass,'pg_catalog.pg_proc'::regclass,'pg_catalog.pg_type'::regclass,'pg_catalog.pg_collation'::regclass)
    UNION ALL SELECT 'public', extname, 'extension' FROM pg_catalog.pg_extension WHERE extname <> 'plpgsql'
    UNION ALL SELECT 'public', evtname, 'event trigger' FROM pg_catalog.pg_event_trigger
    UNION ALL SELECT 'public', srvname, 'foreign server' FROM pg_catalog.pg_foreign_server
    UNION ALL SELECT 'public', fdwname, 'foreign data wrapper' FROM pg_catalog.pg_foreign_data_wrapper
    UNION ALL SELECT 'public', pubname, 'publication' FROM pg_catalog.pg_publication
    UNION ALL SELECT 'public', subname, 'subscription' FROM pg_catalog.pg_stat_subscription
    UNION ALL SELECT 'public', oid::text, 'large object' FROM pg_catalog.pg_largeobject_metadata
    UNION ALL SELECT nspname, nspname, 'schema' FROM pg_catalog.pg_namespace
    WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema')
    ORDER BY schema, name, type`
  );
}
async function assertVisibleSchema(connection: PoolConnection, _schema: string) {
  // Unlike information_schema, pg_catalog inventories are not filtered to the
  // caller's object grants. USAGE/CREATE must still hold on the exact namespace.
  const [privilege] = await rows(
    connection,
    "SELECT has_schema_privilege(current_user, 'public', 'USAGE') AS usable, has_schema_privilege(current_user, 'public', 'CREATE') AS creatable"
  );
  if (!privilege?.usable || !privilege.creatable)
    throw new InstallationError(
      409,
      "database_privileges",
      "PostgreSQL denied access to the public schema. Ask the database administrator to grant USAGE and CREATE on public to the service account in the dedicated database configured by DATABASE_NAME (or DATABASE_URL), then retry."
    );
}
async function probe(connection: PoolConnection, schema: string) {
  await assertVisibleSchema(connection, schema);
  const prefix = `__nlistly_probe_${randomUUID().replaceAll("-", "")}`;
  const parent = identifier(`${prefix}_p`),
    child = identifier(`${prefix}_c`);
  let operation = "CREATE TABLE";
  await rows(connection, "SAVEPOINT installation_probe");
  try {
    await rows(connection, `CREATE TABLE public.${parent} (id integer PRIMARY KEY)`);
    operation = "CREATE TABLE with REFERENCES";
    await rows(
      connection,
      `CREATE TABLE public.${child} (id integer PRIMARY KEY, "parentId" integer REFERENCES public.${parent}(id))`
    );
    operation = "ALTER TABLE";
    await rows(connection, `ALTER TABLE public.${child} ADD COLUMN value integer NULL`);
    operation = "CREATE INDEX";
    await rows(connection, `CREATE INDEX ${identifier(`${prefix}_idx`)} ON public.${child}(value)`);
    operation = "INSERT";
    await rows(connection, `INSERT INTO public.${parent} (id) VALUES (1)`);
    await rows(connection, `INSERT INTO public.${child} (id,"parentId",value) VALUES (1,1,0)`);
    operation = "SELECT";
    await rows(connection, `SELECT id,value FROM public.${child} WHERE id=1`);
    operation = "UPDATE";
    await rows(connection, `UPDATE public.${child} SET value=1 WHERE id=1`);
    operation = "DELETE";
    await rows(connection, `DELETE FROM public.${child} WHERE id=1`);
    await rows(connection, `DELETE FROM public.${parent} WHERE id=1`);
    operation = "DROP TABLE";
    await rows(connection, `DROP TABLE public.${child}`);
    await rows(connection, `DROP TABLE public.${parent}`);
  } catch {
    throw new InstallationError(
      409,
      "database_privileges",
      `The ${operation} capability check failed on verification tables. Ask the database administrator to check the service account's grants and PostgreSQL logs for the exact database configured in DATABASE_NAME (or DATABASE_URL), then retry Check connection and privileges. The same service account must own application objects and have public schema USAGE and CREATE plus runtime SELECT, INSERT, UPDATE and DELETE access. No application records were changed by this probe.`
    );
  } finally {
    try {
      await rows(connection, "ROLLBACK TO SAVEPOINT installation_probe");
      await rows(connection, "RELEASE SAVEPOINT installation_probe");
    } catch {
      throw new InstallationError(
        409,
        "probe_cleanup",
        "Database capability probe cleanup requires operator review."
      );
    }
  }
}

/** Canonical schema-only metadata: never reads application rows or auto-increment counters. */
export async function installationSchemaMetadata(
  connection: PoolConnection,
  _schema: string,
  _coreOnly = false
) {
  const queries = [
    `SELECT c.relname AS "TABLE_NAME",c.relkind::text AS "TABLE_TYPE",c.relpersistence::text AS persistence,
      c.relrowsecurity AS "rowSecurity",c.relforcerowsecurity AS "forceRowSecurity",c.relreplident::text AS "replicaIdentity",c.reloptions AS options
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m','f','S') ORDER BY c.relname`,
    `SELECT c.relname AS "TABLE_NAME",a.attname AS "COLUMN_NAME",a.attnum AS position,
      pg_catalog.format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS "notNull",
      pg_catalog.pg_get_expr(d.adbin,d.adrelid,false) AS "default",a.attidentity::text AS identity,a.attgenerated::text AS generated,
      CASE WHEN a.attcollation=0 THEN NULL ELSE cn.nspname||'.'||co.collname END AS collation
      FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      LEFT JOIN pg_catalog.pg_collation co ON co.oid=a.attcollation LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid=co.collnamespace
      WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`,
    `SELECT t.relname AS "TABLE_NAME",i.relname AS "INDEX_NAME",pg_catalog.pg_get_indexdef(x.indexrelid,0,false) AS definition,
      x.indisunique AS unique,x.indisprimary AS primary,x.indisvalid AS valid,x.indisready AS ready,x.indnullsnotdistinct AS "nullsNotDistinct"
      FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid JOIN pg_catalog.pg_class t ON t.oid=x.indrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname=$1 ORDER BY t.relname,i.relname`,
    `SELECT c.relname AS "TABLE_NAME",co.conname AS "CONSTRAINT_NAME",co.contype::text AS type,
      pg_catalog.pg_get_constraintdef(co.oid,false) AS definition,co.convalidated AS validated,co.conenforced AS enforced,
      co.condeferrable AS deferrable,co.condeferred AS deferred
      FROM pg_catalog.pg_constraint co JOIN pg_catalog.pg_class c ON c.oid=co.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 ORDER BY c.relname,co.conname`,
    `SELECT c.relname AS "TABLE_NAME",s.seqtypid::regtype::text AS type,s.seqstart::text AS start,s.seqincrement::text AS increment,
      s.seqmin::text AS min,s.seqmax::text AS max,s.seqcache::text AS cache,s.seqcycle AS cycle
      FROM pg_catalog.pg_sequence s JOIN pg_catalog.pg_class c ON c.oid=s.seqrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 ORDER BY c.relname`,
    `SELECT t.typname AS name,t.typtype::text AS type,t.typnotnull AS "notNull",t.typdefault AS "default",
      CASE WHEN t.typbasetype=0 THEN NULL ELSE pg_catalog.format_type(t.typbasetype,t.typtypmod) END AS base,
      ARRAY(SELECT e.enumlabel FROM pg_catalog.pg_enum e WHERE e.enumtypid=t.oid ORDER BY e.enumsortorder) AS labels
      FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=$1 AND t.typtype IN ('e','d','r') ORDER BY t.typname`,
    `SELECT c.relname AS "TABLE_NAME",pg_catalog.pg_get_viewdef(c.oid,false) AS definition
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('v','m') ORDER BY c.relname`,
    `SELECT c.relname AS "TABLE_NAME",t.tgname AS name,t.tgenabled::text AS enabled,pg_catalog.pg_get_triggerdef(t.oid,false) AS definition
      FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND NOT t.tgisinternal ORDER BY c.relname,t.tgname`,
    `SELECT p.proname AS name,pg_catalog.pg_get_function_identity_arguments(p.oid) AS arguments,pg_catalog.pg_get_functiondef(p.oid) AS definition
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.prokind IN ('f','p') ORDER BY p.proname,arguments`,
    `SELECT c.relname AS "TABLE_NAME",p.polname AS name,p.polcmd::text AS command,p.polpermissive AS permissive,
      pg_catalog.pg_get_expr(p.polqual,p.polrelid,false) AS using,pg_catalog.pg_get_expr(p.polwithcheck,p.polrelid,false) AS check
      FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid=p.polrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 ORDER BY c.relname,p.polname`,
    `SELECT c.collname AS name,c.collprovider::text AS provider,c.collisdeterministic AS deterministic,c.collencoding AS encoding,
      c.collcollate AS collate,c.collctype AS ctype,c.colllocale AS locale,c.collicurules AS rules,c.collversion AS version,
      pg_catalog.pg_collation_actual_version(c.oid) AS "actualVersion"
      FROM pg_catalog.pg_collation c JOIN pg_catalog.pg_namespace n ON n.oid=c.collnamespace WHERE n.nspname=$1 ORDER BY c.collname,c.collencoding`,
  ];
  const result: Row[][] = [];
  for (const query of queries) result.push(await rows(connection, query, ["public"]));
  return result;
}
const metadataHash = (metadata: Row[][]) => sha256(JSON.stringify(metadata));
type Manifest = {
  format: 2;
  dialect: "postgresql";
  baselineHash: string;
  migrationHash: string;
  coveredWhen: number;
  coveredTag: string;
  sourceTables: Record<string, unknown>;
  expectedMetadata: Row[][];
  expectedObjects: Row[];
};
type Assets = {
  manifest: Manifest;
  statements: string[];
  seeds: string[];
  compatibility: SchemaCompatibility[];
};
type SchemaCompatibility = { when: number; hash: string; before: Row[][]; after: Row[][] };
// Pin the reviewed PostgreSQL metadata delta without changing the deployed baseline.
const OFFER_COMPATIBILITY_WHEN = 1796010600000;
const OFFER_COMPATIBILITY_HASH = "963f110c34d5ee56615efd7a4fab58e9da523908f05423521402f479d4ff80a6";
const INDUCTION_COMPATIBILITY_WHEN = 1796352375450;
const INDUCTION_COMPATIBILITY_HASH =
  "6ea4aeabce3ea01f472d5710cdf08f637e08f57417329b6e1d8be1e14ac14f61";

export function createInstallationStore(pool: Pool, options?: { assetsDirectory?: string }) {
  const assetsDirectory =
    options?.assetsDirectory ?? fileURLToPath(new URL("../../installation/", import.meta.url));
  const migrationsDirectory = join(assetsDirectory, "../drizzle-postgresql");
  let migrationFiles: MigrationMeta[] | undefined;
  function migrations() {
    try {
      const files = (migrationFiles ??= readMigrationFiles({
        migrationsFolder: migrationsDirectory,
      }));
      if (
        !files.length ||
        files.some(
          (entry, index) =>
            !Number.isSafeInteger(entry.folderMillis) ||
            (index > 0 && entry.folderMillis <= files[index - 1]!.folderMillis)
        )
      )
        throw blocked();
      return files;
    } catch {
      throw new InstallationError(
        503,
        "installation_assets",
        "Installation assets could not be verified."
      );
    }
  }
  function verifyLedger(ledger: Row[], manifest: Manifest) {
    const files = migrations();
    const latest = Number(ledger.at(-1)?.created_at);
    const expected = files.filter(
      (entry) => entry.folderMillis <= latest && entry.folderMillis > manifest.coveredWhen
    );
    const required = [
      { folderMillis: manifest.coveredWhen, hash: manifest.baselineHash },
      ...expected,
    ];
    if (
      !ledger.length ||
      ledger.length !== required.length ||
      !files.some((entry) => entry.folderMillis === latest) ||
      ledger.some(
        (entry, index) =>
          Number(entry.created_at) !== required[index]!.folderMillis ||
          entry.hash !== required[index]!.hash
      )
    )
      throw blocked();
    return latest;
  }

  let assetsPromise: Promise<Assets> | undefined;
  async function assets(): Promise<Assets> {
    return (assetsPromise ??= (async () => {
      try {
        const [ddl, seedSql, rawManifest] = await Promise.all([
          readFile(join(assetsDirectory, "baseline.sql"), "utf8"),
          readFile(join(assetsDirectory, "system-seeds.sql"), "utf8"),
          readFile(join(assetsDirectory, "manifest.json"), "utf8"),
        ]);
        const manifest = JSON.parse(rawManifest) as Manifest;
        const split = (sql: string) =>
          sql
            .split("--> statement-breakpoint")
            .map((value) => value.trim())
            .filter(Boolean);
        const statements = split(ddl),
          seeds = split(seedSql);
        const files = migrations();
        const baseline = files[0];
        if (
          manifest.format !== 2 ||
          manifest.dialect !== "postgresql" ||
          !baseline ||
          manifest.coveredWhen !== baseline.folderMillis ||
          manifest.migrationHash !== baseline.hash ||
          manifest.baselineHash !== sha256(`${ddl}\n${seedSql}`) ||
          !Array.isArray(manifest.expectedMetadata) ||
          manifest.expectedMetadata.length !== 11 ||
          !Array.isArray(manifest.expectedObjects) ||
          !statements.length ||
          !manifest.expectedMetadata[0]?.some((row) => row.TABLE_NAME === "installation_control")
        )
          throw blocked();
        const compatibility: SchemaCompatibility[] = [];
        for (const required of [
          {
            when: OFFER_COMPATIBILITY_WHEN,
            filename: "offer-schema-compatibility.json",
            hash: OFFER_COMPATIBILITY_HASH,
          },
          {
            when: INDUCTION_COMPATIBILITY_WHEN,
            filename: "induction-schema-compatibility.json",
            hash: INDUCTION_COMPATIBILITY_HASH,
          },
          {
            when: 1796707766360,
            filename: "access-schema-compatibility.json",
            hash: "c5aacefa2bc7ab69e644d7cd554d2fb265622b85a7187b90bf50675fd6dfc255",
          },
        ]) {
          if (files.at(-1)!.folderMillis < required.when) continue;
          const asset = JSON.parse(
            await readFile(join(assetsDirectory, required.filename), "utf8")
          ) as {
            format: number;
            migrations: SchemaCompatibility[];
          };
          if (asset.format !== 1 || sha256(JSON.stringify(asset)) !== required.hash)
            throw blocked();
          compatibility.push(...asset.migrations);
        }
        for (const entry of compatibility) {
          if (!files.some((file) => file.folderMillis === entry.when && file.hash === entry.hash))
            throw blocked();
        }
        return { manifest, statements, seeds, compatibility };
      } catch {
        throw new InstallationError(
          503,
          "installation_assets",
          "Installation assets could not be verified."
        );
      }
    })());
  }
  async function locked<T>(connection: PoolConnection, schema: string, action: () => Promise<T>) {
    try {
      await rows(connection, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `nlistly:installation:${schema}`,
      ]);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "55P03")
        throw new InstallationError(
          409,
          "installation_busy",
          "Another installation operation is in progress. Retry after it finishes."
        );
      throw error;
    }
    return action();
  }
  async function control(connection: PoolConnection) {
    const result = await rows(
      connection,
      'SELECT id,"installationId","baselineHash","baselineWhen",phase,"nextStep","completedAt","firstAdminEmployeeId" FROM public.installation_control'
    );
    if (
      result.length !== 1 ||
      result[0]!.id !== 1 ||
      typeof result[0]!.installationId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(
        result[0]!.installationId as string
      )
    )
      throw blocked();
    return result[0]!;
  }
  async function classify(connection: PoolConnection, schema: string): Promise<InstallationState> {
    await assertVisibleSchema(connection, schema);
    const inventory = await objects(connection, schema);
    if (!inventory.length) return { state: "setup", stage: "database" };
    if (
      inventory.some((object) => object.schema !== "public") ||
      !inventory.some((object) => object.name === "installation_control" && object.type === "r")
    )
      throw blocked();
    const unowned = await rows(
      connection,
      `SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND NOT pg_catalog.pg_has_role(current_user,c.relowner,'USAGE') LIMIT 1`
    );
    if (unowned.length)
      throw new InstallationError(
        409,
        "database_privileges",
        "PostgreSQL application objects are not owned by the runtime/migration service account or an inherited owner role. Schema CREATE alone does not grant runtime access or ALTER privileges. Ask the database administrator to verify object ownership and DATABASE_USERNAME (or DATABASE_URL) in this dedicated database, then retry; do not reset installation metadata."
      );
    const row = await control(connection);
    const { manifest, compatibility } = await assets();
    if (
      row.baselineHash !== manifest.baselineHash ||
      Number(row.baselineWhen) !== manifest.coveredWhen ||
      Number(row.nextStep) !== 1
    )
      throw blocked();
    if (row.phase === "administrator") {
      if (row.completedAt || row.firstAdminEmployeeId !== null) throw blocked();
    } else if (
      row.phase !== "complete" ||
      !row.completedAt ||
      !Number.isSafeInteger(Number(row.firstAdminEmployeeId)) ||
      Number(row.firstAdminEmployeeId) < 1
    )
      throw blocked();
    const ledger = await rows(
      connection,
      "SELECT hash,created_at FROM public.__drizzle_migrations ORDER BY created_at,id"
    );
    const latest = verifyLedger(ledger, manifest);
    const actual = await installationSchemaMetadata(connection, schema);
    if (latest === manifest.coveredWhen) {
      if (JSON.stringify(inventory) !== JSON.stringify(manifest.expectedObjects)) throw blocked();
      if (metadataHash(actual) !== metadataHash(manifest.expectedMetadata)) throw blocked();
    } else {
      const baselineRelations = new Set(manifest.expectedMetadata[0]!.map((row) => row.TABLE_NAME));
      const expectedMetadata = manifest.expectedMetadata.map((group) => [...group]);
      for (const change of compatibility.filter((entry) => entry.when <= latest)) {
        for (const [index, before] of change.before.entries()) {
          const expected = expectedMetadata[index]!;
          for (const removed of before) {
            const position = expected.findIndex(
              (row) => JSON.stringify(row) === JSON.stringify(removed)
            );
            if (position < 0) throw blocked();
            expected.splice(position, 1);
          }
          expected.push(...change.after[index]!);
        }
      }
      for (const [index, expected] of expectedMetadata.entries()) {
        const observed = new Set(actual[index]!.map((row) => JSON.stringify(row)));
        if (expected.some((row) => !observed.has(JSON.stringify(row)))) throw blocked();
        const required = new Set(expected.map((row) => JSON.stringify(row)));
        if (
          actual[index]!.some(
            (row) => baselineRelations.has(row.TABLE_NAME) && !required.has(JSON.stringify(row))
          )
        )
          throw blocked();
      }
    }
    return row.phase === "administrator"
      ? { state: "setup", stage: "administrator" }
      : { state: "ready" };
  }
  async function connected<T>(action: (connection: PoolConnection) => Promise<T>): Promise<T> {
    let connection: PoolConnection | undefined;
    let committed = false;
    try {
      connection = await acquire(pool);
      await rows(connection, "BEGIN");
      await rows(connection, "SET LOCAL search_path = public");
      await rows(connection, "SET LOCAL statement_timeout = '15s'");
      await rows(connection, "SET LOCAL lock_timeout = '10s'");
      const result = await action(connection);
      await rows(connection, "COMMIT");
      committed = true;
      return result;
    } catch (error) {
      if (error instanceof InstallationError) throw error;
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "42501")
        throw new InstallationError(
          409,
          "database_privileges",
          "PostgreSQL denied access to the configured database or a required operation. Verify DATABASE_NAME and DATABASE_USERNAME (or DATABASE_URL) and ask the database administrator to grant the service account CONNECT on the dedicated database, USAGE and CREATE on public, and ownership of its application objects plus runtime privileges. Then retry Check connection and privileges; a new installation token cannot repair database permissions."
        );
      if (code === "28P01" || code === "28000")
        throw new InstallationError(
          503,
          "database_authentication",
          "PostgreSQL rejected the service-account sign-in. Check DATABASE_USERNAME and DATABASE_PASSWORD (or DATABASE_URL credentials) and the PostgreSQL authentication policy on the server; do not enter database credentials in this page. Restart the API/container after configuration changes, then retry Check connection and privileges."
        );
      if (code === "3D000")
        throw new InstallationError(
          503,
          "database_not_found",
          "The database named in DATABASE_NAME (or DATABASE_URL) does not exist. Correct the database name or ask the administrator to create the intended dedicated PostgreSQL database and grant the service account access. Nlistly creates application objects, not the database itself. Restart the API/container after configuration changes, then retry."
        );
      if (["42P01", "42703", "3F000"].includes(String(code))) throw blocked();
      throw unavailable();
    } finally {
      if (connection && !retired.has(connection)) {
        if (!committed)
          try {
            await rows(connection, "ROLLBACK");
          } catch {
            retire(connection);
          }
        if (!retired.has(connection)) connection.release();
      }
    }
  }
  return {
    async status(): Promise<InstallationState> {
      try {
        return await connected(async (connection) => {
          const info = await databaseInfo(connection);
          return classify(connection, info.schema);
        });
      } catch (error) {
        return error instanceof InstallationError && error.status === 409
          ? { state: "blocked", message: error.message }
          : { state: "unavailable", message: "Database is unavailable." };
      }
    },
    async diagnose(): Promise<InstallationDatabaseReport> {
      return connected(async (connection) => {
        const info = await databaseInfo(connection);
        return locked(connection, info.schema, async () => {
          await classify(connection, info.schema);
          await probe(connection, info.schema);
          return { ...info, privileges: "verified" };
        });
      });
    },
    async initialize(input: {
      organisationName: string;
      timeZone: string;
      confirmSchema: string;
    }): Promise<void> {
      validateWizard(input);
      await connected(async (connection) => {
        const info = await databaseInfo(connection);
        if (input.confirmSchema !== info.schema)
          throw new InstallationError(
            409,
            "schema_confirmation",
            "The database schema confirmation does not match."
          );
        await locked(connection, info.schema, async () => {
          const state = await classify(connection, info.schema);
          if (state.state !== "setup" || state.stage !== "database") throw blocked();
          const { manifest, statements, seeds } = await assets();
          await probe(connection, info.schema);
          if ((await objects(connection, info.schema)).length) throw blocked();
          // DDL, seeds, ownership and ledger commit atomically; a pre-commit crash
          // leaves the database empty, with no partial checkpoint to replay.
          for (const statement of statements) await rows(connection, statement);
          for (const seed of seeds) await rows(connection, seed);
          if (
            metadataHash(await installationSchemaMetadata(connection, info.schema)) !==
            metadataHash(manifest.expectedMetadata)
          )
            throw blocked();
          await rows(
            connection,
            'INSERT INTO public.org_units (name,"parentId") VALUES ($1,NULL) RETURNING id',
            [input.organisationName]
          );
          const [organisation] = await rows(connection, "SELECT id FROM public.org_units");
          if (Number(organisation?.id) !== 1) throw blocked();
          await rows(
            connection,
            'INSERT INTO public.organisation_control (id,"timeZone",revision) VALUES (1,$1,1)',
            [input.timeZone]
          );
          await rows(
            connection,
            "INSERT INTO public.__drizzle_migrations (hash,created_at) VALUES ($1,$2)",
            [manifest.baselineHash, manifest.coveredWhen]
          );
          await rows(
            connection,
            'INSERT INTO public.installation_control (id,"installationId","baselineHash","baselineWhen",phase,"nextStep") VALUES (1,$1,$2,$3,\'administrator\',1)',
            [randomUUID(), manifest.baselineHash, manifest.coveredWhen]
          );
          // Keep the immutable baseline checkpoint, then install known additive
          // migrations in this same transaction before exposing business pages.
          for (const migration of migrations().filter(
            (entry) => entry.folderMillis > manifest.coveredWhen
          )) {
            for (const statement of migration.sql.map((sql) => sql.trim()).filter(Boolean))
              await rows(connection, statement);
            await rows(
              connection,
              "INSERT INTO public.__drizzle_migrations (hash,created_at) VALUES ($1,$2)",
              [migration.hash, migration.folderMillis]
            );
          }
          if ((await classify(connection, info.schema)).stage !== "administrator") throw blocked();
        });
      });
    },
    async complete(input: InitialAdministrator): Promise<{ id: number }> {
      validateAdministrator(input);
      return connected(async (connection) => {
        const info = await databaseInfo(connection);
        return locked(connection, info.schema, async () => {
          const state = await classify(connection, info.schema);
          if (state.state !== "setup" || state.stage !== "administrator")
            throw new InstallationError(
              409,
              "installation_closed",
              "Initial administrator provisioning is not available."
            );
          const [marker] = await rows(
            connection,
            "SELECT phase FROM public.installation_control WHERE id=1 FOR UPDATE"
          );
          if (marker?.phase !== "administrator") throw blocked();
          const [latest] = await rows(
            connection,
            "SELECT created_at FROM public.__drizzle_migrations ORDER BY created_at DESC LIMIT 1"
          );
          for (const migration of migrations().filter(
            (entry) => entry.folderMillis > Number(latest?.created_at)
          )) {
            for (const statement of migration.sql.map((sql) => sql.trim()).filter(Boolean))
              await rows(connection, statement);
            await rows(
              connection,
              "INSERT INTO public.__drizzle_migrations (hash,created_at) VALUES ($1,$2)",
              [migration.hash, migration.folderMillis]
            );
          }
          // Resumed setup must enforce the same post-migration metadata check as
          // fresh initialization and upgrades before committing any administrator.
          if ((await classify(connection, info.schema)).stage !== "administrator") throw blocked();
          const [count] = await rows(connection, "SELECT COUNT(*) AS count FROM public.employees");
          if (Number(count?.count) !== 0) throw blocked();
          const [employee] = await rows(
            connection,
            `INSERT INTO public.employees
            (namecode,"firstName","lastName",email,"orgUnitId","securityRole",disabled,"teamId","roleId","competencyId","lineManagerId","locationId")
            VALUES ($1,$2,$3,$4,1,'admin',false,NULL,NULL,NULL,NULL,NULL) RETURNING id`,
            [input.username, input.firstName, input.lastName, input.email ?? null]
          );
          const id = Number(employee?.id);
          if (!Number.isSafeInteger(id) || id < 1) throw blocked();
          await rows(
            connection,
            `INSERT INTO public.audit_events ("entityType","entityId",action,"changedBy","changedByEmployeeId",details)
            VALUES ('installation',1,'complete',$1,$2,$3::jsonb)`,
            [input.username, id, JSON.stringify({ firstAdminEmployeeId: id })]
          );
          const completed = await rows(
            connection,
            `UPDATE public.installation_control SET phase='complete',"completedAt"=CURRENT_TIMESTAMP,"firstAdminEmployeeId"=$1
            WHERE id=1 AND phase='administrator' RETURNING id`,
            [id]
          );
          if (completed.length !== 1) throw blocked();
          return { id };
        });
      });
    },
    async upgradeExisting(): Promise<void> {
      await connected(async (connection) => {
        const info = await databaseInfo(connection);
        await locked(connection, info.schema, async () => {
          const state = await classify(connection, info.schema);
          if (state.state === "setup") return; // startup never initializes or provisions an administrator
          if (state.state !== "ready") throw blocked();
          const [lastMigration] = await rows(
            connection,
            "SELECT created_at FROM public.__drizzle_migrations ORDER BY created_at DESC LIMIT 1"
          );
          const pending = migrations().filter(
            (entry) => entry.folderMillis > Number(lastMigration?.created_at)
          );
          try {
            for (const migration of pending) {
              for (const statement of migration.sql.map((sql) => sql.trim()).filter(Boolean))
                await rows(connection, statement);
              await rows(
                connection,
                "INSERT INTO public.__drizzle_migrations (hash,created_at) VALUES ($1,$2)",
                [migration.hash, migration.folderMillis]
              );
            }
            if ((await classify(connection, info.schema)).state !== "ready") throw blocked();
          } catch (error) {
            if (error instanceof InstallationError) throw error;
            // The surrounding transaction rolls back schema, data and ledger.
            // Retrying cannot replay a partially committed PostgreSQL migration.
            throw new InstallationError(
              409,
              "migration_recovery",
              "PostgreSQL migration failed and was rolled back. Review the server-side migration assets and PostgreSQL logs, repair the migration, then retry. Do not reset the ownership marker or migration ledger."
            );
          }
        });
      });
    },
  };
}
export type InstallationStore = ReturnType<typeof createInstallationStore>;
export { objects as installationSchemaObjects };
