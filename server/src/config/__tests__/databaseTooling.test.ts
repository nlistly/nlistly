import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

describe("isolated PostgreSQL tooling configuration", () => {
  it("pins every database component in the hermetic harness instead of inheriting deployment values", () => {
    const source = `import assert from 'node:assert/strict'; await import(${JSON.stringify(join(root, "server/vitest.setup.ts"))}); for (const key of ['DATABASE_HOST','DATABASE_PORT','DATABASE_NAME','DATABASE_USERNAME','DATABASE_PASSWORD']) assert.equal(process.env[key]==='',true,key); console.log('hermetic database environment verified');`;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        join(root, "node_modules/tsx/dist/loader.mjs"),
        "--input-type=module",
        "--eval",
        source,
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 20000,
        env: {
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          DATABASE_HOST: "deployment.invalid",
          DATABASE_PORT: "15432",
          DATABASE_NAME: "private",
          DATABASE_USERNAME: "private",
          DATABASE_PASSWORD: "synthetic-private",
        },
      }
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("hermetic database environment verified");
  });
  it.each(["components", "url", "mixed"])(
    "loads Drizzle's actual config using %s without deployment files or connections",
    (mode) => {
      const directory = mkdtempSync(join(tmpdir(), "database-tooling-"));
      try {
        mkdirSync(join(directory, "server/src/auth"), { recursive: true });
        mkdirSync(join(directory, "server/src/config"), { recursive: true });
        cpSync(join(root, "drizzle.config.ts"), join(directory, "drizzle.config.ts"));
        cpSync(
          join(root, "server/src/config/configuration.ts"),
          join(directory, "server/src/config/configuration.ts")
        );
        cpSync(
          join(root, "server/src/auth/samlConfiguration.ts"),
          join(directory, "server/src/auth/samlConfiguration.ts")
        );
        mkdirSync(join(directory, "server/src/push"), { recursive: true });
        cpSync(
          join(root, "server/src/push/config.ts"),
          join(directory, "server/src/push/config.ts")
        );
        cpSync(
          join(root, "server/drizzle-postgresql"),
          join(directory, "server/drizzle-postgresql"),
          { recursive: true }
        );
        symlinkSync(join(root, "node_modules"), join(directory, "node_modules"));
        writeFileSync(join(directory, "package.json"), '{"type":"module"}');
        writeFileSync(join(directory, ".env"), "");
        writeFileSync(
          join(directory, "deny-network.cjs"),
          `
const net=require('node:net');const original=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){const options=Array.isArray(args[0])?args[0][0]:args[0];const path=typeof options==='string'?options:options?.path;
if(typeof path==='string' && path.startsWith(process.env.TMPDIR+'/tsx-') && path.endsWith('/'+process.ppid+'.pipe'))return original.apply(this,args);
process.stderr.write('OUTBOUND_CONNECTION_ATTEMPT');throw new Error('Network blocked in tooling fixture');};`
        );
        const env: Record<string, string> = {
          PATH: process.env.PATH!,
          TMPDIR: directory,
          HOME: directory,
          NODE_ENV: "test",
        };
        if (mode !== "url")
          Object.assign(env, {
            DATABASE_HOST: "db.invalid",
            DATABASE_PORT: "15432",
            DATABASE_NAME: "fixture database",
            DATABASE_USERNAME: "fixture user",
            DATABASE_PASSWORD: " synthetic $:@/%?#'password ",
          });
        if (mode !== "components")
          env.DATABASE_URL = "postgresql://fixture@other.invalid:5432/fixture?sslmode=verify-full";
        const script =
          mode === "mixed"
            ? `
import assert from 'node:assert/strict';
await assert.rejects(()=>import('./drizzle.config.ts'),{message:'PostgreSQL database configuration is missing or invalid'});
console.log('tooling verified');`
            : `
import assert from 'node:assert/strict';
const {default:config}=await import('./drizzle.config.ts');
assert.equal(config.dialect,'postgresql');
const credentials=config.dbCredentials;
if(process.env.DATABASE_URL){assert.equal(credentials.url===process.env.DATABASE_URL,true);}
else {for(const [key,envKey] of [['host','DATABASE_HOST'],['database','DATABASE_NAME'],['user','DATABASE_USERNAME'],['password','DATABASE_PASSWORD']])assert.equal(credentials[key]===process.env[envKey],true,key);assert.equal(credentials.port,15432);assert.equal('url' in credentials,false);}
console.log('tooling verified');`;
        const result = spawnSync(
          process.execPath,
          [
            "--require",
            join(directory, "deny-network.cjs"),
            "--import",
            join(root, "node_modules/tsx/dist/loader.mjs"),
            "--input-type=module",
            "--eval",
            script,
          ],
          { cwd: directory, env, encoding: "utf8", timeout: 20000 }
        );
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("tooling verified");
        expect(result.stderr).not.toContain("OUTBOUND_CONNECTION_ATTEMPT");
        if (mode !== "mixed") {
          const checked = spawnSync(
            process.execPath,
            [
              "--require",
              join(directory, "deny-network.cjs"),
              join(root, "node_modules/drizzle-kit/bin.cjs"),
              "check",
            ],
            { cwd: directory, env, encoding: "utf8", timeout: 20000 }
          );
          expect(checked.status, checked.stderr).toBe(0);
          expect(checked.stdout).toContain("Everything's fine");
          expect(checked.stderr).not.toContain("OUTBOUND_CONNECTION_ATTEMPT");
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );
});
