import { sql, type SQL } from "drizzle-orm";

/** REQ identity folds case and surrounding Unicode whitespace, never accents or punctuation. */
export const canonicalRequisitionKey = (value: string): string =>
  value.replace(/^[\p{White_Space}\uFEFF]+|[\p{White_Space}\uFEFF]+$/gu, "").toLowerCase();
/** Persist a single canonical reference; SQL NULL represents an unassigned REQ. */
export const normalizeRequisitionReference = (value: string | null | undefined): string | null =>
  value == null ? null : canonicalRequisitionKey(value) || null;

/**
 * Enumerate Unicode White_Space plus BOM: POSIX space and locale regex classes
 * are not the JavaScript set (notably NBSP/NEL/BOM). PostgreSQL 18's built-in
 * Unicode collation gives locale-independent Unicode lowercase, including
 * expanding dotted I and contextual final sigma. Compare the result under C.
 * Keep the literal in SQL so generated/check expressions have no parameters.
 */
export function canonicalRequisitionSql(value: SQL): SQL {
  const whitespace = sql.raw(
    "U&'\\0009\\000A\\000B\\000C\\000D\\0020\\0085\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF'"
  );
  return sql`nullif(lower(btrim(${value}, ${whitespace}) COLLATE "pg_unicode_fast") COLLATE "C", '')`;
}
