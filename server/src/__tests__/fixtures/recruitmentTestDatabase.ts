import { memorySql } from "./memoryScopeSql.js";
import { getTableColumns, getTableName, is, Column, SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { db as productionDatabase } from "../../db/index.js";

type Row = Record<string, unknown>;
type Joined = Record<string, Row | undefined>;
const dialect = new PgDialect();
export function memoryDatabase(initial: Record<string, Row[]> = {}) {
  const rows = structuredClone(initial);
  const operations: Array<{ kind: string; table: string; values?: Row; sql?: string }> = [];
  let transactionTail: Promise<unknown> = Promise.resolve();
  let failTable: string | undefined;
  const tableRows = (table: Table) => (rows[getTableName(table)] ??= []);
  function value(column: unknown, row: Joined): unknown {
    if (is(column, Column)) {
      const key = Object.entries(getTableColumns(column.table)).find(
        ([, candidate]) => candidate.name === column.name
      )?.[0];
      return key ? row[getTableName(column.table)]?.[key] : undefined;
    }
    return undefined;
  }
  function matches(condition: SQL | undefined, row: Joined): boolean {
    if (!condition) return true;
    const query = dialect.sqlToQuery(condition);
    return Boolean(memorySql(query.sql, query.params, row, rows));
  }
  const database = {
    select(fields?: Record<string, unknown>) {
      let from: Table;
      let condition: SQL | undefined;
      let limit = Infinity;
      let group: unknown[] = [];
      const joins: Array<{ table: Table; condition: SQL; left: boolean }> = [];
      const query = {
        from(table: Table) {
          from = table;
          return query;
        },
        where(predicate: SQL) {
          condition = predicate;
          return query;
        },
        limit(n: number) {
          limit = n;
          return query;
        },
        orderBy(..._columns: unknown[]) {
          return query;
        },
        groupBy(...columns: unknown[]) {
          group = columns;
          return query;
        },
        leftJoin(table: Table, predicate: SQL) {
          joins.push({ table, condition: predicate, left: true });
          return query;
        },
        innerJoin(table: Table, predicate: SQL) {
          joins.push({ table, condition: predicate, left: false });
          return query;
        },
        for(mode: string) {
          operations.push({ kind: "lock", table: getTableName(from), sql: mode });
          return query;
        },
        async then<TResult1 = Row[], TResult2 = never>(
          onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
        ): Promise<TResult1 | TResult2> {
          try {
            operations.push({
              kind: "select",
              table: getTableName(from),
              sql: condition ? dialect.sqlToQuery(condition).sql : undefined,
            });
            let joined: Joined[] = tableRows(from).map((row) => ({ [getTableName(from)]: row }));
            for (const join of joins) {
              joined = joined.flatMap((base) => {
                const matching = tableRows(join.table).filter((r) =>
                  matches(join.condition, { ...base, [getTableName(join.table)]: r })
                );
                return matching.length
                  ? matching.map((r) => ({ ...base, [getTableName(join.table)]: r }))
                  : join.left
                    ? [base]
                    : [];
              });
            }
            joined = joined.filter((r) => matches(condition, r));
            const hasAggregate =
              fields &&
              Object.values(fields).some(
                (v) => is(v, SQL) && /count\(/i.test(dialect.sqlToQuery(v).sql)
              );
            const grouped = new Map<string, Joined[]>();
            for (const row of joined) {
              const key = JSON.stringify(group.map((column) => value(column, row)));
              grouped.set(key, [...(grouped.get(key) ?? []), row]);
            }
            const groups: Joined[][] = group.length
              ? [...grouped.values()]
              : hasAggregate
                ? [joined]
                : joined.map((r) => [r]);
            const result: Row[] = groups.slice(0, limit).map((members) =>
              fields
                ? Object.fromEntries(
                    Object.entries(fields).map(([key, column]) => {
                      if (is(column, SQL)) {
                        const rendered = dialect.sqlToQuery(column).sql;
                        if (/count\(/i.test(rendered)) {
                          const ref = rendered.match(/"([^"]+)"\."([^"]+)"/);
                          return [
                            key,
                            ref
                              ? members.filter((r) => r[ref[1]!]?.[ref[2]!] != null).length
                              : members.length,
                          ];
                        }
                        return [
                          key,
                          memorySql(
                            rendered,
                            dialect.sqlToQuery(column).params,
                            members[0] ?? {},
                            rows
                          ) ?? null,
                        ];
                      }
                      return [key, value(column, members[0] ?? {}) ?? null];
                    })
                  )
                : { ...members[0]?.[getTableName(from)] }
            );
            return onfulfilled ? onfulfilled(result) : (result as TResult1);
          } catch (error) {
            if (onrejected) return onrejected(error);
            throw error;
          }
        },
      };
      return query;
    },
    insert(table: Table) {
      return {
        values(input: Row | Row[]) {
          let result: Row[] | undefined;
          function execute() {
            if (result) return result;
            if (getTableName(table) === failTable) throw new Error("simulated storage failure");
            result = [];
            for (const record of Array.isArray(input) ? input : [input]) {
              const id = Math.max(0, ...tableRows(table).map((r) => Number(r.id))) + 1;
              const made = {
                ...(getTableName(table) === "employees"
                  ? { competencyId: null, roleAssignmentRevision: 1 }
                  : {}),
                id,
                ...structuredClone(record),
              };
              tableRows(table).push(made);
              result.push(made);
              operations.push({
                kind: "insert",
                table: getTableName(table),
                values: structuredClone(record),
              });
            }
            return result;
          }
          return {
            async returning(fields?: Record<string, unknown>) {
              return execute().map((record) =>
                fields
                  ? Object.fromEntries(
                      Object.entries(fields).map(([key, column]) => [
                        key,
                        value(column, { [getTableName(table)]: record }),
                      ])
                    )
                  : { ...record }
              );
            },
            then<TResult1 = Row[], TResult2 = never>(
              onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
              onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
            ) {
              return Promise.resolve().then(execute).then(onfulfilled, onrejected);
            },
          };
        },
      };
    },
    update(table: Table) {
      return {
        set(changes: Row) {
          return {
            async where(condition: SQL) {
              if (getTableName(table) === failTable) throw new Error("simulated storage failure");
              for (const row of tableRows(table))
                if (matches(condition, { [getTableName(table)]: row }))
                  Object.assign(row, structuredClone(changes));
              operations.push({
                kind: "update",
                table: getTableName(table),
                values: structuredClone(changes),
              });
            },
          };
        },
      };
    },
    delete(table: Table) {
      return {
        async where(condition: SQL) {
          rows[getTableName(table)] = tableRows(table).filter(
            (row) => !matches(condition, { [getTableName(table)]: row })
          );
          operations.push({ kind: "delete", table: getTableName(table) });
        },
      };
    },
    transaction<T>(action: (transaction: typeof productionDatabase) => Promise<T>): Promise<T> {
      const task = transactionTail.then(async () => {
        const before = structuredClone(rows);
        operations.push({ kind: "transaction", table: "" });
        try {
          return await action(database as unknown as typeof productionDatabase);
        } catch (error) {
          for (const key of Object.keys(rows)) delete rows[key];
          Object.assign(rows, before);
          throw error;
        }
      });
      transactionTail = task.catch(() => undefined);
      return task;
    },
  };
  return {
    database,
    rows,
    operations,
    failInsertsInto: (table: string) => {
      failTable = table;
    },
  };
}
