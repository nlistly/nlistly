import ExcelJS from "exceljs";
import yauzl from "yauzl";
import { SaxesParser } from "saxes";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { HistoricalColumns, HistoricalInspection, HistoricalSourceRow } from "@nlistly/shared";
import { CapabilityError } from "../capability/capabilityError.js";

export const DEFAULT_HISTORICAL_COLUMNS: HistoricalColumns = {
  area: "A",
  code: "B",
  title: "C",
  selfScore: "E",
  evidence: "F",
  assessorScore: "G",
  notes: "H",
};
function invalid(message: string): never {
  throw new CapabilityError(400, "invalid_workbook", message);
}
async function checkArchive(bytes: Buffer): Promise<void> {
  if (!bytes.length || bytes.length > 5 * 1024 * 1024)
    invalid("Choose a valid Excel .xlsx workbook up to 5 MB.");
  await new Promise<void>((resolve, reject) => {
    yauzl.fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => {
        if (error || !zip) {
          reject(new Error("archive"));
          return;
        }
        let total = 0;
        let count = 0;
        let done = false;
        let sheets = 0;
        let nodes = 0;
        let allocatedCells = 0;
        let merges = 0;
        const sheetIds = new Set<number>();
        const point = (address: string) => {
          const match = /^\$?([A-Z]{1,3})\$?([1-9]\d*)$/.exec(address);
          if (!match) throw new Error("dimension");
          const column = [...match[1]!].reduce(
            (value, character) => value * 26 + character.charCodeAt(0) - 64,
            0
          );
          const row = Number(match[2]);
          if (column > 64 || row > 2000) throw new Error("dimension");
          return { column, row };
        };
        const allocate = (count: number) => {
          allocatedCells += count;
          if (allocatedCells > 50000) throw new Error("allocation");
        };
        const rangeSize = (reference: string, sparseMatrix = false) => {
          if (reference.length > 16000) throw new Error("range");
          const parts = reference.split(":");
          if (parts.length > 2) throw new Error("range");
          const from = point(parts[0] ?? "");
          const to = point(parts[1] ?? parts[0] ?? "");
          if (to.row < from.row || to.column < from.column) throw new Error("range");
          const height = to.row - from.row + 1;
          const cells = height * (to.column - from.column + 1);
          // Each defined name owns separate row/cell arrays indexed by absolute
          // coordinates; a distant singleton costs more than one indexed slot.
          return cells + (sparseMatrix ? to.row + 1 + height * (to.column + 1) : 0);
        };
        const nameKey = (key: string) => {
          // ExcelJS uses plain-object dictionaries for names and referenced sheets.
          // Inherited entries must never become writable cell-matrix targets.
          if (key in Object.prototype) throw new Error("name");
        };
        const definedName = (value: string) => {
          // ExcelJS materialises absolute named ranges, including on unused sheets.
          // Accept only unambiguous literal references for this unused metadata;
          // broken legacy names without an absolute address remain harmless.
          let quoted = false;
          let start = 0;
          const references: string[] = [];
          for (let index = 0; index < value.length; index++) {
            if (value[index] === "'") quoted = !quoted;
            else if (value[index] === "," && !quoted) {
              references.push(value.slice(start, index));
              start = index + 1;
            }
          }
          references.push(value.slice(start));
          if (quoted) throw new Error("name");
          for (const reference of references) {
            if (!/\$\w+\$\d+/.test(reference)) continue;
            const match =
              /^(?:(?:'((?:[^']|'')*)'|([^'!^\s]+))!)?(\$?[A-Z]{1,3}\$?[1-9]\d*(?::\$?[A-Z]{1,3}\$?[1-9]\d*)?)$/.exec(
                reference.trim()
              );
            if (!match) throw new Error("name");
            nameKey(match[1] || match[2] || "undefined");
            allocate(rangeSize(match[3]!, true));
          }
        };
        const fail = () => {
          if (!done) {
            done = true;
            zip.close();
            reject(new Error("archive"));
          }
        };
        zip.on("error", fail);
        zip.on("entry", (entry: yauzl.Entry) => {
          count++;
          if (
            count > 1000 ||
            entry.uncompressedSize > 16 * 1024 * 1024 ||
            total + entry.uncompressedSize > 32 * 1024 * 1024 ||
            /vbaProject|externalLinks/i.test(entry.fileName) ||
            entry.generalPurposeBitFlag & 1
          ) {
            fail();
            return;
          }
          const segments = entry.fileName.split("/");
          if (
            segments.some(
              (part, index) =>
                part === "." || part === ".." || (!part && index < segments.length - 1)
            ) ||
            (/xl\/worksheets\/sheet\d+[.]xml/i.test(entry.fileName) &&
              !/^xl\/worksheets\/sheet\d+[.]xml$/i.test(entry.fileName))
          ) {
            fail();
            return;
          }
          if (entry.fileName.endsWith("/")) {
            zip.readEntry();
            return;
          }
          zip.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              fail();
              return;
            }
            const parser = /\.(?:xml|rels)$/i.test(entry.fileName)
              ? new SaxesParser({ xmlns: false })
              : null;
            const decoder = new StringDecoder("utf8");
            const worksheet = /^xl\/worksheets\/[^/]+\.xml$/i.test(entry.fileName);
            const workbook = entry.fileName === "xl/workbook.xml";
            let depth = 0;
            let rows = 0;
            let nameDepth: number | null = null;
            let nameText = "";
            parser?.on("doctype", () => {
              throw new Error("doctype");
            });
            parser?.on("opentag", (tag) => {
              if (++nodes > 200000 || ++depth > 128) throw new Error("structure");
              const name = tag.name.split(":").at(-1);
              if (workbook && name === "sheet") {
                const id = tag.attributes.sheetId ?? "";
                if (
                  ++sheets > 30 ||
                  !/^[1-9]\d*$/.test(id) ||
                  Number(id) > 50000 ||
                  sheetIds.has(Number(id))
                )
                  throw new Error("sheets");
                sheetIds.add(Number(id));
              }
              if (nameDepth !== null) throw new Error("name");
              if (workbook && name === "definedName") {
                nameKey(tag.attributes.name ?? "undefined");
                nameDepth = depth;
                nameText = "";
              }
              if (!worksheet) return;
              if (
                name === "row" &&
                (++rows > 2000 ||
                  !/^[1-9]\d*$/.test(tag.attributes.r ?? "") ||
                  Number(tag.attributes.r) > 2000)
              )
                throw new Error("rows");
              if (name === "c") {
                point(tag.attributes.r ?? "");
                allocate(1);
              }

              if (name === "mergeCell" || name === "dimension") {
                const size = rangeSize(tag.attributes.ref ?? "");
                if (name === "mergeCell") {
                  allocate(size);
                  if (++merges > 1000) throw new Error("merges");
                }
              }
            });
            const namedText = (value: string) => {
              if (nameDepth === null) return;
              nameText += value;
              if (nameText.length > 16000) throw new Error("name");
            };
            parser?.on("text", namedText);
            parser?.on("cdata", () => {
              // ExcelJS discards CDATA rather than joining it with ordinary text.
              // Reject ambiguous names before that projection can bypass key or
              // allocation checks; observations outside defined names are intact.
              if (nameDepth !== null) throw new Error("name");
            });
            parser?.on("closetag", () => {
              if (nameDepth === depth) {
                definedName(nameText);
                nameDepth = null;
                nameText = "";
              }
              depth--;
            });
            stream.on("data", (chunk: Buffer) => {
              total += chunk.length;
              try {
                if (total > 32 * 1024 * 1024) throw new Error("size");
                parser?.write(decoder.write(chunk));
              } catch {
                stream.destroy();
                fail();
              }
            });
            stream.on("error", fail);
            stream.on("end", () => {
              if (done) return;
              try {
                parser?.write(decoder.end()).close();
                zip.readEntry();
              } catch {
                fail();
              }
            });
          });
        });
        zip.on("end", () => {
          if (!done) {
            done = true;
            resolve();
          }
        });
        zip.readEntry();
      }
    );
  }).catch(() =>
    invalid(
      "Choose a valid Excel .xlsx workbook within the supported archive limits (no macros or external workbooks)."
    )
  );
}
async function loadWorkbook(bytes: Buffer) {
  await checkArchive(bytes);
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(bytes as unknown as ExcelJS.Buffer, {
      ignoreNodes: ["cols", "dataValidations", "extLst"],
    });
  } catch {
    return invalid("Choose a valid Excel .xlsx workbook.");
  }
  if (
    book.worksheets.length > 30 ||
    book.worksheets.some((sheet) => sheet.rowCount > 2000 || sheet.columnCount > 64)
  )
    invalid("Workbook exceeds the supported limit of 30 sheets, 2,000 rows and 64 columns.");
  return book;
}
function text(cell: ExcelJS.Cell, formula = false): string {
  let value = cell.value;
  if (value && typeof value === "object" && ("formula" in value || "sharedFormula" in value)) {
    if (!formula)
      return invalid(
        `Formula in actual assessment cell ${cell.address}; replace it with a confirmed value.`
      );
    value = value.result ?? null;
  }
  if (value === null || value === undefined) return "";
  let result: string;
  if (typeof value === "object") {
    if ("richText" in value) result = value.richText.map((part) => part.text).join("");
    else if ("text" in value) result = value.text;
    else return invalid(`Unsupported value in cell ${cell.address}.`);
  } else result = String(value);
  if (result.length > 16000) invalid(`Cell ${cell.address} exceeds 16,000 characters.`);
  return result.trim();
}
function dateSuggestion(filename: string) {
  const match = filename.match(/(?:^|\D)(\d{4})(\d{2})(\d{2})(?:\D|$)/);
  if (!match) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
    ? date
    : null;
}
function assessmentRows(
  sheet: ExcelJS.Worksheet,
  columns: HistoricalColumns
): HistoricalSourceRow[] {
  if (
    Object.values(columns).some((column) => !/^[A-Z]{1,2}$/.test(column)) ||
    new Set(Object.values(columns)).size !== 7
  )
    invalid("Choose seven different valid source columns.");
  const rows: HistoricalSourceRow[] = [];
  let area = "";
  let textBytes = 0;
  for (let row = 3; row <= sheet.rowCount; row++) {
    const cell = (column: string) => sheet.getCell(`${column}${row}`);
    const code = text(cell(columns.code));
    const title = text(cell(columns.title));
    if (!code && !title) continue;
    if (!code || !title) invalid(`Row ${row} needs both a criterion code and title.`);
    area = text(cell(columns.area)) || area;
    const value = {
      row,
      area,
      code,
      title,
      selfScore: text(cell(columns.selfScore)) || null,
      evidence: text(cell(columns.evidence)),
      assessorScore: text(cell(columns.assessorScore)) || null,
      notes: text(cell(columns.notes)),
    };
    textBytes += Object.values(value).reduce<number>(
      (total, field) => total + (typeof field === "string" ? Buffer.byteLength(field) : 0),
      0
    );
    if (textBytes > 2 * 1024 * 1024)
      invalid("Expanded assessment text exceeds the supported 2 MB limit.");
    rows.push(value);
  }
  if (
    !rows.length ||
    rows.length > 500 ||
    new Set(rows.map((row) => row.code)).size !== rows.length
  )
    invalid("Expected 1–500 uniquely coded assessment rows.");
  return rows;
}
export async function inspectHistoricalWorkbook(
  filename: string,
  bytes: Buffer,
  columns = DEFAULT_HISTORICAL_COLUMNS
): Promise<HistoricalInspection> {
  if (!/^[^/\\\u0000-\u001f]{1,200}\.xlsx$/i.test(filename))
    invalid("Choose a valid .xlsx filename without path characters.");
  const book = await loadWorkbook(bytes);
  const sheet = book.getWorksheet("Competency Evaluation");
  if (!sheet) invalid('Workbook needs a "Competency Evaluation" sheet.');
  const rows = assessmentRows(sheet, columns);
  const expectations = book.getWorksheet("Level Expectations");
  let achieved: string | null = null;
  if (expectations)
    for (let row = 1; row <= expectations.rowCount; row++) {
      if (/^Highest .* Level Achieved$/i.test(text(expectations.getCell(`C${row}`), true))) {
        const result = text(expectations.getCell(`D${row}`), true);
        if (result && result !== "N/A") {
          achieved = result;
          break;
        }
      }
    }
  const assessor = rows.flatMap((row) =>
    [...row.notes.matchAll(/\b\d{8}\s*[-–]\s*([A-Za-z][A-Za-z0-9_.-]{1,49})\s*[-–]/g)].map(
      (match) => match[1]!
    )
  );
  const unique = [...new Set(assessor)];
  const suggestedQualification = achieved ?? (text(sheet.getCell("D2"), true) || null);
  if (suggestedQualification && suggestedQualification.length > 200)
    invalid(
      "Historical qualification text exceeds 200 characters; confirm and correct the source value."
    );
  return {
    filename,
    fileHash: createHash("sha256").update(bytes).digest("hex"),
    namecode: filename.match(/^([A-Za-z0-9_.]+)(?:\s+-\s+|\.xlsx$)/i)?.[1] ?? null,
    suggestedDate: dateSuggestion(filename),
    suggestedQualification,
    suggestedAssessor: unique.length === 1 ? unique[0]! : null,
    rows,
    warnings: [
      "Confirm the historical date, qualification and assessor; filename, cached formula results and comment text are suggestions, not verified facts.",
      ...(rows.some((row) => row.notes && /\b\d{8}\b/.test(row.notes))
        ? [
            "Dated commentary may differ from the filename date. Preserve the original numeric scores and commentary, including any disagreements.",
          ]
        : []),
    ],
  };
}
/** Configuration-only source. Adjacent computed match flags are not targets. */
export async function readHistoricalExpectations(bytes: Buffer) {
  const book = await loadWorkbook(bytes);
  const sheet = book.getWorksheet("Level Expectations");
  if (!sheet) invalid('Workbook needs a "Level Expectations" sheet.');
  const evaluation = book.getWorksheet("Competency Evaluation");
  const sourceRows = evaluation ? assessmentRows(evaluation, DEFAULT_HISTORICAL_COLUMNS) : [];
  const criteria: Array<{ code: string; name: string; area: string }> = [];
  const qualifications: Array<{ name: string; targets: Array<{ code: string; target: number }> }> =
    [];
  for (let column = 4; column <= sheet.columnCount; column++) {
    const header = text(sheet.getCell(2, column), true).replace(/\s+/g, " ");
    if (!/Expectation$/i.test(header)) continue;
    const label = header.replace(/\s*Expectation$/i, "");
    const name = label === "Associate" ? "SwAssociate" : label === "Grad" ? "SwGrad" : label;
    const targets: Array<{ code: string; target: number }> = [];
    for (let row = 3; row <= sheet.rowCount; row++) {
      const code = text(sheet.getCell(`B${row}`), true);
      const title = text(sheet.getCell(`C${row}`), true);
      if (!code || !title) continue;
      const raw = text(sheet.getCell(row, column), true);
      if (!/^[0-4]$/.test(raw)) invalid(`Expected a literal 0–4 target for ${code}.`);
      targets.push({ code, target: Number(raw) });
      if (qualifications.length === 0)
        criteria.push({
          code,
          name: title,
          area:
            sourceRows.find((source) => source.title === title || source.code === code)?.area ?? "",
        });
    }
    qualifications.push({ name, targets });
  }
  if (!criteria.length || !qualifications.length) invalid("No competency expectations found.");
  return { criteria, qualifications, sourceScores: [0, 1, 2, 3, 4] };
}
