/** Compose safe captions and rendered chart pixels, not a DOM screenshot.
 * No sources are fetched; all inputs are from the authorised visible DTO. */
export async function composeCapabilityPng(
  lines: string[],
  charts: Array<{ title: string; subtitle: string; url: string | null }>,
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
  const images = await Promise.all(
    charts.map(async (chart) => {
      const captions = [...wrap(chart.title), ...wrap(chart.subtitle)];
      if (!chart.url)
        return {
          captions: [
            ...captions,
            "No disclosed bands to plot - hidden / unconfigured is not zero.",
          ],
          image: null,
          height: 0,
        };
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        const timer = window.setTimeout(() => reject(new Error("Chart image timed out")), 10000);
        img.onload = () => {
          window.clearTimeout(timer);
          resolve(img);
        };
        img.onerror = () => {
          window.clearTimeout(timer);
          reject(new Error("Chart image could not be decoded"));
        };
        img.src = chart.url!;
      });
      if (!image.naturalWidth || !image.naturalHeight) throw new Error("Chart has no pixels");
      return {
        captions,
        image,
        height: ((width - 2 * pad) * image.naturalHeight) / image.naturalWidth,
      };
    })
  );
  const height = Math.ceil(
    2 * pad +
      text.length * lineHeight +
      images.reduce((sum, image) => sum + image.captions.length * lineHeight + image.height + 32, 0)
  );
  if (height > 15000)
    throw new Error("Summary is too large; select fewer criteria or print instead");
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
  for (const entry of images) {
    for (const caption of entry.captions) {
      ctx.fillText(caption, pad, y);
      y += lineHeight;
    }
    if (entry.image) {
      ctx.drawImage(entry.image, pad, y, width - 2 * pad, entry.height);
      y += entry.height;
    }
    y += 32;
  }
  const url = canvas.toDataURL("image/png");
  if (!url.startsWith("data:image/png;base64,")) throw new Error("PNG rendering failed");
  return url;
}
