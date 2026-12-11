import sanitizeHtml from "sanitize-html";
import type {
  EmailEventSetting,
  EmailTemplate,
  EmailLogo,
  EmailPreview,
  EmailRenderItem,
} from "@nlistly/shared";
export const SUPPORTED_VARIABLES = [
  "recipientName",
  "eventName",
  "count",
  "items",
  "appUrl",
  "brandName",
] as const;
export function safeHeader(value: string): string {
  if (typeof value !== "string" || /[\x00-\x1f\x7f]/.test(value) || value.length > 998)
    throw new Error("Invalid email header");
  return value;
}
export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!
  );
}
export function checkVariables(value: string) {
  for (const match of value.matchAll(/{{\s*([^{}]+)\s*}}/g))
    if (!(SUPPORTED_VARIABLES as readonly string[]).includes(match[1]!.trim()))
      throw new Error("Unsupported email variable");
  if (
    value
      .replace(/{{\s*(recipientName|eventName|count|items|appUrl|brandName)\s*}}/g, "")
      .match(/{{|}}/)
  )
    throw new Error("Invalid email variable");
}
export function sanitiseHtml(value: string): string {
  if (typeof value !== "string" || value.length > 65536) throw new Error("Email content too large");
  checkVariables(value);
  return clean(value);
}
function clean(value: string) {
  return sanitizeHtml(value, {
    allowedTags: [
      "p",
      "br",
      "strong",
      "em",
      "b",
      "i",
      "u",
      "ul",
      "ol",
      "li",
      "a",
      "h1",
      "h2",
      "h3",
      "blockquote",
      "span",
      "div",
      "table",
      "tbody",
      "tr",
      "td",
      "th",
    ],
    allowedAttributes: { a: ["href", "title"], "*": ["style"] },
    allowedSchemes: ["https"],
    allowProtocolRelative: false,
    allowedStyles: {
      "*": {
        color: [/^#[0-9a-fA-F]{3,6}$/, /^(red|blue|black|white|gray)$/],
        "background-color": [/^#[0-9a-fA-F]{3,6}$/],
        "text-align": [/^(left|right|center)$/],
        "font-weight": [/^(normal|bold|[1-9]00)$/],
      },
    },
  });
}
export function validateLogo(logo: EmailLogo | null): Buffer | null {
  if (logo === null) return null;
  if (
    !logo ||
    typeof logo.base64 !== "string" ||
    logo.base64.length > 180000 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(logo.base64) ||
    typeof logo.alt !== "string" ||
    logo.alt.length > 150
  )
    throw new Error("Invalid logo");
  const bytes = Buffer.from(logo.base64, "base64");
  if (bytes.length > 131072 || bytes.toString("base64") !== logo.base64)
    throw new Error("Invalid logo bytes");
  let width = 0,
    height = 0;
  if (
    logo.mime === "image/png" &&
    bytes.length >= 45 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString("ascii", 12, 16) === "IHDR" &&
    bytes.toString("ascii", bytes.length - 8, bytes.length - 4) === "IEND"
  ) {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (
    logo.mime === "image/jpeg" &&
    bytes.length > 20 &&
    bytes.readUInt16BE(0) === 0xffd8 &&
    bytes.readUInt16BE(bytes.length - 2) === 0xffd9
  ) {
    for (let pos = 2; pos + 9 < bytes.length;) {
      if (bytes[pos] !== 0xff) break;
      const marker = bytes[pos + 1]!;
      if (marker === 0xda || marker === 0xd9) break;
      const length = bytes.readUInt16BE(pos + 2);
      if (length < 2 || pos + length + 2 > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        height = bytes.readUInt16BE(pos + 5);
        width = bytes.readUInt16BE(pos + 7);
        break;
      }
      pos += length + 2;
    }
  }
  if (!width || !height || width > 1024 || height > 512)
    throw new Error("Invalid logo image or dimensions (maximum 1024×512)");
  return bytes;
}
export interface RenderContext {
  recipientName: string;
  eventName: string;
  items: EmailRenderItem[];
  total?: number;
  overflowLinks?: EmailRenderItem[];
  appUrl: string;
}
export const EMAIL_ITEM_LIMIT = 100;
export function renderEmail(
  event: Pick<EmailEventSetting, "subject" | "bodyHtml">,
  template: EmailTemplate,
  context: RenderContext
): EmailPreview & { logo: Buffer | null } {
  safeHeader(event.subject);
  safeHeader(context.recipientName);
  safeHeader(context.eventName);
  safeHeader(template.brandName);
  checkVariables(event.subject);
  const origin = new URL(context.appUrl);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== "/"
  )
    throw new Error("Invalid canonical application URL");
  const total = context.total ?? context.items.length;
  if (!Number.isSafeInteger(total) || total < context.items.length)
    throw new Error("Invalid notification item count");
  const toLink = (item: EmailRenderItem) => {
    if (!item.path.startsWith("/") || item.path.startsWith("//") || /[\\\x00-\x1f]/.test(item.path))
      throw new Error("Invalid notification link");
    const url = new URL(item.path, origin);
    if (url.origin !== origin.origin) throw new Error("Invalid notification origin");
    return { title: item.title.slice(0, 300), url: url.href };
  };
  const links = context.items.slice(0, EMAIL_ITEM_LIMIT).map(toLink);
  if (total > links.length) {
    const hidden = total - links.length;
    if (context.overflowLinks?.length) {
      links.push(
        ...context.overflowLinks.map((item) =>
          toLink({
            ...item,
            title: `${item.title} - ${hidden} more item(s) across the linked work areas`,
          })
        )
      );
    } else {
      links.push({ title: `${hidden} more - view all current work in Nlistly`, url: origin.href });
    }
  }
  const values: Record<string, string> = {
    recipientName: context.recipientName,
    eventName: context.eventName,
    count: String(total),
    appUrl: origin.origin,
    brandName: template.brandName,
  };
  const itemHtml = `<ul>${links.map((item) => `<li><a href="${escapeHtml(item.url)}">${escapeHtml(item.title)}</a></li>`).join("")}</ul>`;
  const replace = (source: string, html: boolean) =>
    source.replace(/{{\s*(\w+)\s*}}/g, (_, key: string) =>
      key === "items"
        ? html
          ? itemHtml
          : links.map((item) => `${item.title}: ${item.url}`).join("\n")
        : html
          ? escapeHtml(values[key] ?? "")
          : (values[key] ?? "")
    );
  const subject = safeHeader(replace(event.subject, false));
  if (!/^#[0-9a-fA-F]{6}$/.test(template.accentColor)) throw new Error("Invalid accent colour");
  const body = clean(replace(sanitiseHtml(event.bodyHtml), true));
  const header = clean(replace(sanitiseHtml(template.headerHtml), true));
  const footer = clean(replace(sanitiseHtml(template.footerHtml), true));
  const logo = validateLogo(template.logo);
  const html = `<!doctype html><html><body><div style="max-width:640px;margin:auto;border-top:4px solid ${template.accentColor};font-family:Arial,sans-serif">${logo ? `<img src="cid:nlistly-logo" width="160" alt="${escapeHtml(template.logo!.alt)}">` : ""}<h1>${escapeHtml(template.brandName)}</h1>${header}${body}${footer}</div></body></html>`;
  const textSource = `${replace(sanitiseHtml(template.headerHtml), false)}\n${replace(sanitiseHtml(event.bodyHtml), false)}\n${replace(sanitiseHtml(template.footerHtml), false)}`;
  const text = `${template.brandName}\n${sanitizeHtml(
    textSource.replace(/<br\s*\/?>|<\/(p|li|h[123])>/g, "\n"),
    { allowedTags: [], allowedAttributes: {} }
  )
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")}`;
  return { subject, html, text, logo };
}
