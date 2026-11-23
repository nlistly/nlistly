export type RequisitionLinkKind = "rar" | "req";
export type RequisitionLinkTemplates = { rar: string | null; req: string | null };
export type RequisitionLinkSettings = RequisitionLinkTemplates & { version: number };

const tokenFor = (kind: RequisitionLinkKind) => (kind === "rar" ? "{#RAR}" : "{#REQ}");

export function requisitionTemplateError(
  template: string | null | undefined,
  kind: RequisitionLinkKind
): string | null {
  if (template == null || template === "") return null;
  const token = tokenFor(kind);
  if (template.length > 2048 || /[\u0000-\u0020\u007f]/u.test(template))
    return "Use a URL of up to 2048 characters without spaces or control characters.";
  if (!template.includes(token) || /[{}]/u.test(template.replaceAll(token, "")))
    return `Include ${token}; other placeholders are not supported.`;
  try {
    const marker = "__nlistly_identifier__";
    const url = new URL(template.replaceAll(token, marker));
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.origin.includes(marker)
    )
      return "Use an absolute HTTP(S) URL with a fixed host and no username or password.";
    return null;
  } catch {
    return "Use an absolute HTTP(S) URL.";
  }
}

/** Encode the identifier as a value, never as URL structure; invalid settings fail closed. */
export function requisitionUrl(
  template: string | null | undefined,
  kind: RequisitionLinkKind,
  identifier: string | null | undefined
): string | null {
  if (!template || !identifier?.trim() || requisitionTemplateError(template, kind)) return null;
  try {
    const encoded = encodeURIComponent(identifier);
    const token = tokenFor(kind);
    let marker = "__nlistly_identifier__";
    while (template.includes(marker)) marker += "_";
    const result = template.replaceAll(token, encoded);
    // Encoding does not neutralize dot segments. Compare browser-normalized
    // paths against literal substitution so identifiers cannot change structure.
    const expectedPath = new URL(template.replaceAll(token, marker)).pathname.replaceAll(
      marker,
      encoded
    );
    return new URL(result).pathname === expectedPath ? result : null;
  } catch {
    return null;
  }
}
