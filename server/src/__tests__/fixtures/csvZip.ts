import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { Response as SuperagentResponse } from "superagent";

export function binaryParser(
  response: SuperagentResponse,
  callback: (error: Error | null, body: Buffer) => void
) {
  const chunks: Buffer[] = [];
  response.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  response.on("end", () => callback(null, Buffer.concat(chunks)));
  response.on("error", (error: Error) => callback(error, Buffer.alloc(0)));
}

export function verifiedZipEntries(archive: Buffer): Map<string, string> {
  const directory = mkdtempSync(join(tmpdir(), "nlistly-export-"));
  try {
    const filename = join(directory, "backup.zip");
    writeFileSync(filename, archive, { mode: 0o600 });
    execFileSync("unzip", ["-t", filename], { stdio: "pipe" });
    const entries = new Map<string, string>();
    let offset = 0;
    while (archive.readUInt32LE(offset) === 0x04034b50) {
      const length = archive.readUInt32LE(offset + 18);
      const nameLength = archive.readUInt16LE(offset + 26),
        extraLength = archive.readUInt16LE(offset + 28);
      const name = archive.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
      const start = offset + 30 + nameLength + extraLength;
      entries.set(name, inflateRawSync(archive.subarray(start, start + length)).toString("utf8"));
      offset = start + length;
    }
    return entries;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
