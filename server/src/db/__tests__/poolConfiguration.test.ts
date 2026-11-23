import { describe, expect, it } from "vitest";
import { postgresPoolConfiguration } from "../poolConfiguration.js";

describe("PostgreSQL pool configuration", () => {
  it("passes separate target and literal credentials directly to pg without URL encoding", () => {
    const password = " synthetic $:@/%?#'\\password ";
    const config = postgresPoolConfiguration({
      DATABASE_HOST: "db.invalid",
      DATABASE_PORT: "15432",
      DATABASE_NAME: "fixture database",
      DATABASE_USERNAME: "fixture user",
      DATABASE_PASSWORD: password,
    });
    expect(config).toMatchObject({
      host: "db.invalid",
      port: 15432,
      database: "fixture database",
      user: "fixture user",
      max: 10,
      connectionTimeoutMillis: 5000,
      options: "-c timezone=UTC",
      application_name: "nlistly",
      keepAlive: true,
    });
    expect(config.password === password).toBe(true);
    expect(config).not.toHaveProperty("connectionString");
    expect(config.types).toBeDefined();
  });
  it("defaults the separate port to 5432 and keeps an explicit numeric pool bound", () => {
    const config = postgresPoolConfiguration({
      DATABASE_HOST: "::1",
      DATABASE_NAME: "fixture",
      DATABASE_USERNAME: "fixture",
      DATABASE_PASSWORD: "synthetic",
      DATABASE_CONNECTION_LIMIT: "3",
    });
    expect(config).toMatchObject({ host: "::1", port: 5432, max: 3 });
  });
  it("rejects ambiguous or incomplete separate settings without exposing their contents", () => {
    const separate = {
      DATABASE_HOST: "db.invalid",
      DATABASE_NAME: "fixture",
      DATABASE_USERNAME: "fixture",
      DATABASE_PASSWORD: "synthetic-private",
    };
    for (const environment of [
      { ...separate, DATABASE_URL: "postgres://other.invalid/other" },
      { ...separate, DATABASE_NAME: "" },
      { ...separate, DATABASE_PORT: "65536" },
    ]) {
      expect(() => postgresPoolConfiguration(environment)).toThrow(
        "PostgreSQL database configuration is missing or invalid"
      );
      try {
        postgresPoolConfiguration(environment);
      } catch (error) {
        expect(String(error)).not.toContain("synthetic-private");
      }
    }
  });
  it("uses only the explicit PostgreSQL target and a bounded UTC pool", () => {
    const config = postgresPoolConfiguration({
      DATABASE_URL: "postgresql://fixture@db.invalid:5432/nlistly",
    });
    expect(config).toMatchObject({
      connectionString: "postgresql://fixture@db.invalid:5432/nlistly",
      max: 10,
      connectionTimeoutMillis: 5000,
      options: "-c timezone=UTC",
      application_name: "nlistly",
    });
    expect(
      postgresPoolConfiguration({
        DATABASE_URL: "postgres://fixture@db.invalid/nlistly",
        DATABASE_CONNECTION_LIMIT: "3",
      }).max
    ).toBe(3);
  });
  it.each([
    undefined,
    "",
    "mysql://fixture@db.invalid/nlistly",
    "postgresql://db.invalid/",
    "postgresql://bad%ZZ@db.invalid/nlistly",
  ])("rejects missing, foreign or malformed configuration without exposing it", (value) => {
    expect(() => postgresPoolConfiguration({ DATABASE_URL: value })).toThrow(
      "PostgreSQL database configuration is missing or invalid"
    );
  });
  it.each(["0", "-1", "1.5", "Infinity", "many", ""])(
    "rejects an invalid pool limit %j",
    (limit) => {
      expect(() =>
        postgresPoolConfiguration({
          DATABASE_URL: "postgresql://fixture@db.invalid/nlistly",
          DATABASE_CONNECTION_LIMIT: limit,
        })
      ).toThrow("DATABASE_CONNECTION_LIMIT must be a positive integer");
    }
  );
  it("retains TLS and operator startup settings without allowing them to override UTC", () => {
    const config = postgresPoolConfiguration({
      DATABASE_URL:
        "postgresql://fixture@db.invalid/nlistly?sslmode=verify-full&options=-c%20statement_timeout%3D15000%20-c%20timezone%3DAustralia%2FAdelaide",
    });
    const url = new URL(config.connectionString!);
    expect(url.searchParams.get("sslmode")).toBe("verify-full");
    expect(url.searchParams.has("options")).toBe(false);
    expect(config.options).toBe(
      "-c statement_timeout=15000 -c timezone=Australia/Adelaide -c timezone=UTC"
    );
  });
  it("keeps raw bigint identifiers and counts numeric without silently losing precision", () => {
    const config = postgresPoolConfiguration({
      DATABASE_URL: "postgresql://fixture@db.invalid/nlistly",
    });
    expect(config.types).toBeDefined();
    const parse: (value: string) => unknown = config.types!.getTypeParser(20, "text");
    expect(parse("4294967295")).toBe(4294967295);
    expect(parse("9007199254740991")).toBe(9007199254740991);
    expect(() => parse("9007199254740992")).toThrow(
      "PostgreSQL integer exceeds the safe JavaScript range"
    );
    const bigintArrayOid: number = 1016;
    const array: (value: string) => unknown = config.types!.getTypeParser(bigintArrayOid, "text");
    expect(array("{1,4294967295,NULL}")).toEqual([1, 4294967295, null]);
    expect(() => array("{9007199254740992}")).toThrow(
      "PostgreSQL integer exceeds the safe JavaScript range"
    );
  });
});
