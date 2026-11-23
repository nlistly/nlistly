import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseCsv, stringifyCsv } from "../csv.js";
import { createZip } from "../csvArchive.js";

describe("CSV", () => {
  it("parses BOMs, quoted commas, escaped quotes and embedded line breaks", () => {
    const rows = parseCsv('\uFEFFName,Notes\r\n"Doe, Jane","said ""yes""\r\nand left"\r\n\r\n');
    expect(rows).toEqual([
      ["Name", "Notes"],
      ["Doe, Jane", 'said "yes"\r\nand left'],
    ]);
  });

  it("rejects an unclosed quoted value", () => {
    expect(() => parseCsv('Name\n"unfinished')).toThrow("Unclosed quoted value");
  });

  it("stops at a row budget before parsing the oversized suffix", () => {
    expect(() => parseCsv('Header\nx\n"unterminated', { maxRows: 2 })).toThrow("row limit");
    expect(parseCsv("Header\nx\n", { maxRows: 2 })).toHaveLength(2);
  });
  it("stops at a column budget before parsing the next oversized field", () => {
    expect(() => parseCsv('A,B,"unterminated', { maxColumns: 2 })).toThrow("column limit");
    expect(parseCsv("A,B\nx,y", { maxColumns: 2 })).toHaveLength(2);
  });
  it("serialises dates, JSON, nulls and multiline text without losing columns", () => {
    const csv = stringifyCsv(
      [
        {
          id: 1,
          when: new Date("2026-01-02T03:04:05Z"),
          details: { a: 1 },
          note: "one,\ntwo",
          empty: null,
        },
      ],
      ["id", "when", "details", "note", "empty"]
    );
    expect(parseCsv(csv)).toEqual([
      ["id", "when", "details", "note", "empty"],
      ["1", "2026-01-02T03:04:05.000Z", '{"a":1}', "one,\ntwo", ""],
    ]);
    expect(stringifyCsv([], ["id", "name"])).toContain("id,name");
  });

  it("marks string formulas as literal text but leaves negative numbers numeric", () => {
    const csv = stringifyCsv([{ text: '=HYPERLINK("bad")', number: -5 }], ["text", "number"]);
    expect(parseCsv(csv)[1]).toEqual(['\'=HYPERLINK("bad")', "-5"]);
  });
});

describe("CSV ZIP archive", () => {
  it("writes standard DEFLATE entries with the original bytes", () => {
    const archive = createZip(
      [
        { name: "one.csv", contents: "id,name\r\n1,Jane\r\n" },
        { name: "two.csv", contents: Buffer.from("id\r\n2\r\n") },
      ],
      new Date("2026-01-02T03:04:05Z")
    );
    expect(archive.readUInt32LE(0)).toBe(0x04034b50);
    const nameLength = archive.readUInt16LE(26);
    const compressedLength = archive.readUInt32LE(18);
    const compressedStart = 30 + nameLength;
    const inflated = inflateRawSync(
      archive.subarray(compressedStart, compressedStart + compressedLength)
    ).toString("utf8");
    expect(inflated).toBe("id,name\r\n1,Jane\r\n");
    expect(archive.includes(Buffer.from("one.csv"))).toBe(true);
    expect(archive.includes(Buffer.from("two.csv"))).toBe(true);
    expect(archive.readUInt32LE(archive.length - 22)).toBe(0x06054b50);
  });
});
