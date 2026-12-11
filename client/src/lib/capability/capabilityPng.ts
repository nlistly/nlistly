/** Render the text disclosed in the current team summary without requesting more data. */
export async function composeCapabilityPng(
  lines: string[],
  palette: { surface: string; text: string }
): Promise<string> {
  await document.fonts?.ready;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable");
  const width = 1200,
    pad = 40,
    lineHeight = 27;
  ctx.font = "18px Inter, system-ui, sans-serif";
  const wrap = (text: string): string[] => {
    const rows: string[] = [];
    let row = "";
    for (const word of text.split(/\s+/)) {
      if (!word) continue;
      if (row && ctx.measureText(`${row} ${word}`).width <= width - 2 * pad) {
        row += ` ${word}`;
        continue;
      }
      if (row) {
        rows.push(row);
        row = "";
      }
      // Only an over-wide unbroken token is split between characters.
      for (const char of word) {
        if (ctx.measureText(row + char).width > width - 2 * pad && row) {
          rows.push(row);
          row = "";
        }
        row += char;
      }
    }
    rows.push(row);
    return rows;
  };
  const text = lines.flatMap((line) => [...wrap(line), ""]);
  const height = 2 * pad + text.length * lineHeight;
  if (height > 15000) throw new Error("Summary is too large to export as PNG. Use Print instead.");
  canvas.width = width * 2;
  canvas.height = height * 2;
  ctx.scale(2, 2);
  ctx.fillStyle = palette.surface;
  ctx.fillRect(0, 0, width, height);
  ctx.font = "18px Inter, system-ui, sans-serif";
  ctx.fillStyle = palette.text;
  ctx.textBaseline = "top";
  let y = pad;
  for (const line of text) {
    ctx.fillText(line, pad, y);
    y += lineHeight;
  }
  const url = canvas.toDataURL("image/png");
  if (!url.startsWith("data:image/png;base64,")) throw new Error("PNG rendering failed");
  return url;
}
