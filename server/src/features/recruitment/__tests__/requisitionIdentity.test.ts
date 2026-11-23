import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { canonicalRequisitionKey, canonicalRequisitionSql } from "../requisitionIdentity.js";
import { ownedPostgresTestUrl } from "../../../__tests__/fixtures/postgresFixture.js";

describe("canonical requisition identity", () => {
  it.each([" ", "\t", "\n", "\u00a0", "\uFEFF", "\u0085"])(
    "ignores surrounding whitespace %j without folding accents or punctuation",
    (space) => {
      expect(canonicalRequisitionKey(`${space}ReQ-É${space}`)).toBe("req-é");
      expect(canonicalRequisitionKey(`${space}${space}`)).toBe("");
      expect(canonicalRequisitionKey("REQ-E")).not.toBe(canonicalRequisitionKey("REQ-É"));
      expect(canonicalRequisitionKey("REQ-1")).not.toBe(canonicalRequisitionKey("REQ1"));
    }
  );
});

describe.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)(
  "PostgreSQL canonical requisition identity",
  () => {
    it("matches the exact Unicode White_Space plus BOM set and JavaScript lowercase", async () => {
      const client = new pg.Client({
        connectionString: ownedPostgresTestUrl(process.env.POSTGRES_TEST_DATABASE_URL).href,
      });
      await client.connect();
      try {
        const whitespace: number[] = [];
        for (let point = 0; point <= 0x10ffff; point++) {
          if (/^[\p{White_Space}\uFEFF]$/u.test(String.fromCodePoint(point)))
            whitespace.push(point);
        }
        expect(whitespace).toHaveLength(26);
        const values = whitespace
          .flatMap((point) => {
            const space = String.fromCodePoint(point);
            return [`${space}ReQ-É${space}`, space, `req${space}É`];
          })
          .concat([
            "REQ-E",
            "REQ-É",
            "REQ-1",
            "REQ1",
            "İ",
            "ΟΣ",
            "É",
            "E\u0301",
            "\u200bREQ\u200b",
            "\u180eREQ\u180e",
            "\u001cREQ\u001c",
          ]);
        const query = new PgDialect().sqlToQuery(
          sql`select ${canonicalRequisitionSql(sql`v`)} as key from unnest(${sql.param(values)}::text[]) with ordinality as input(v, position) order by position`
        );
        const result = await client.query<{ key: string | null }>(query.sql, query.params);
        expect(result.rows.map((row) => row.key)).toEqual(
          values.map((value) => canonicalRequisitionKey(value) || null)
        );
      } finally {
        await client.end();
      }
    });
  }
);
