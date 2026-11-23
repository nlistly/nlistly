/** RFC 4180 CSV parsing/serialisation kept local to avoid a runtime dependency. */

export function parseCsv(
  input: string,
  options: { preserveEmptyRows?: boolean; maxRows?: number; maxColumns?: number } = {}
): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (text.trim().length === 0) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let justClosedQuote = false;

  const endRow = () => {
    if (row.length >= (options.maxColumns ?? Infinity))
      throw new Error("CSV column limit exceeded.");
    row.push(field);
    if (options.preserveEmptyRows || row.some((cell) => cell.trim().length > 0)) rows.push(row);
    row = [];
    field = "";
    justClosedQuote = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    if (rows.length >= (options.maxRows ?? Infinity))
      throw new Error("CSV row limit exceeded. Split the file into smaller imports.");
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          justClosedQuote = true;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      if (field.length > 0 || justClosedQuote) {
        throw new Error(`Unexpected quote on row ${rows.length + 1}.`);
      }
      quoted = true;
    } else if (char === ",") {
      if (row.length + 1 >= (options.maxColumns ?? Infinity))
        throw new Error("CSV column limit exceeded.");
      row.push(field);
      field = "";
      justClosedQuote = false;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
    } else {
      if (justClosedQuote && char !== " " && char !== "\t") {
        throw new Error(`Unexpected text after a quoted value on row ${rows.length + 1}.`);
      }
      if (!justClosedQuote) field += char;
    }
  }

  if (quoted) throw new Error(`Unclosed quoted value on row ${rows.length + 1}.`);
  if (field.length > 0 || row.length > 0 || !/[\r\n]$/.test(text)) endRow();
  return rows;
}

function csvValue(value: unknown): string {
  let text: string;
  if (value === null || value === undefined) text = "";
  else if (value instanceof Date) text = value.toISOString();
  else if (typeof value === "object") text = JSON.stringify(value);
  else text = String(value);

  // Keep a spreadsheet from evaluating imported text as a formula. The leading
  // apostrophe is Excel's standard literal-text marker, not part of the value.
  if (typeof value === "string" && /^[=+\-@\t]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function stringifyCsv(rows: Array<Record<string, unknown>>, columns?: string[]): string {
  const keys = columns ?? [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const lines = [keys.map(csvValue).join(",")];
  for (const row of rows) lines.push(keys.map((key) => csvValue(row[key])).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
