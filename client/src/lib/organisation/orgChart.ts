import type { OrgDirectoryPerson } from "@nlistly/shared";

export type OrgIndex = {
  people: OrgDirectoryPerson[];
  byId: Map<number, OrgDirectoryPerson>;
  children: Map<number, number[]>;
  roots: number[];
};

export type OrgView = { focusId: number | null; collapsed: ReadonlySet<number> };
export type OrgRect = { x: number; y: number; width: number; height: number };
export type OrgLine = { text: string; kind: "name" | "detail" };
export type OrgNode = OrgRect & {
  id: number;
  label: string;
  lines: OrgLine[];
  disabled: boolean;
  childCount: number;
  collapsed: boolean;
};
export type OrgGroup = OrgRect & {
  key: string;
  teamId: number;
  managerId: number | null;
  memberIds: number[];
  labelLines: string[];
  headerHeight: number;
};
export type OrgLayout = {
  nodes: OrgNode[];
  groups: OrgGroup[];
  edges: { source: number; target: number; path: string }[];
  width: number;
  height: number;
};

const CARD_WIDTH = 248;
const PADDING = 12;
const GAP = 20;
const COLUMN = 360;

function glyphWidth(char: string): number {
  if (/\p{Mark}/u.test(char)) return 0;
  if (/[MWmw@%&]/u.test(char) || /[^\u0000-\u024f]/u.test(char)) return 14;
  return /[A-Z]/u.test(char) ? 10 : 8;
}

function wrapText(text: string, width = CARD_WIDTH - PADDING * 2): string[] {
  const lines: string[] = [];
  let line = "";
  let used = 0;
  for (const word of text.trim().split(/\s+/u).filter(Boolean)) {
    const chars = Array.from(word);
    const wordWidth = chars.reduce((sum, char) => sum + glyphWidth(char), 0);
    if (line && used + glyphWidth(" ") + wordWidth <= width) {
      line += ` ${word}`;
      used += glyphWidth(" ") + wordWidth;
      continue;
    }
    if (line) {
      lines.push(line);
      line = "";
      used = 0;
    }
    for (const char of chars) {
      const advance = glyphWidth(char);
      if (line && used + advance > width) {
        lines.push(line);
        line = "";
        used = 0;
      }
      line += char;
      used += advance;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : ["-"];
}

/** Compound sibling boxes are decorative containers, never reporting vertices.
 * Left-to-right placement gives every real edge a person endpoint and keeps
 * descendants outside the team container. Both passes are iterative O(n).
 */
export function layoutOrg(index: OrgIndex, view: OrgView): OrgLayout {
  const people = visiblePeople(index, view);
  const visible = new Set(people.map((p) => p.id));
  const nodesById = new Map<number, OrgNode>();
  const heights = new Map<number, number>();
  type Spec = {
    ids: number[];
    key: string;
    teamId: number | null;
    managerId: number | null;
    labelLines: string[];
    headerHeight: number;
    height: number;
  };
  function specsFor(ids: number[]): Spec[] {
    const specs = new Map<string, Spec>();
    for (const id of ids) {
      const p = index.byId.get(id)!;
      const key =
        p.teamId === null
          ? `person:${id}`
          : `team:${p.teamId}:manager:${p.lineManagerId ?? "root"}`;
      let spec = specs.get(key);
      if (!spec) {
        const labelLines = p.teamId === null ? [] : wrapText(p.teamName || `Team #${p.teamId}`);
        spec = {
          ids: [],
          key,
          teamId: p.teamId,
          managerId: p.lineManagerId,
          labelLines,
          headerHeight: labelLines.length ? labelLines.length * 18 + PADDING * 2 : 0,
          height: 0,
        };
        specs.set(key, spec);
      }
      spec.ids.push(id);
    }
    for (const spec of specs.values()) {
      spec.height =
        spec.ids.reduce((sum, id) => sum + heights.get(id)!, 0) +
        GAP * (spec.ids.length - 1) +
        spec.headerHeight +
        (spec.teamId === null ? 0 : PADDING);
    }
    return [...specs.values()];
  }
  const childSpecs = new Map<number, Spec[]>();
  const forestHeight = (specs: Spec[]) =>
    specs.reduce((sum, spec) => sum + spec.height, 0) + Math.max(0, specs.length - 1) * GAP;
  for (let i = people.length - 1; i >= 0; i--) {
    const p = people[i]!;
    const label = `${p.firstName} ${p.lastName}`.trim();
    const lines: OrgLine[] = wrapText(label).map((text) => ({ text, kind: "name" }));
    for (const detail of [
      p.namecode,
      p.title || "No title",
      p.orgUnitName,
      p.disabled ? "Inactive" : null,
    ]) {
      if (detail)
        lines.push(...wrapText(detail).map((text) => ({ text, kind: "detail" as const })));
    }
    const childCount = index.children.get(p.id)?.length ?? 0;
    const height = lines.length * 18 + PADDING * 2 + (childCount ? 24 : 0);
    nodesById.set(p.id, {
      id: p.id,
      label,
      lines,
      disabled: p.disabled,
      childCount,
      collapsed: view.collapsed.has(p.id),
      x: 0,
      y: 0,
      width: CARD_WIDTH,
      height,
    });
    const specs = specsFor((index.children.get(p.id) ?? []).filter((id) => visible.has(id)));
    childSpecs.set(p.id, specs);
    heights.set(p.id, Math.max(height, forestHeight(specs)));
  }
  const roots = people
    .filter((p) => p.lineManagerId === null || !visible.has(p.lineManagerId))
    .map((p) => p.id);
  const rootSpecs = specsFor(roots);
  const groups: OrgGroup[] = [];
  const queue = [{ specs: rootSpecs, depth: 0, y: GAP }];
  let maxX = 0;
  for (let q = 0; q < queue.length; q++) {
    const { specs, depth, y } = queue[q]!;
    let top = y;
    for (const spec of specs) {
      const x = GAP + depth * COLUMN;
      if (spec.teamId !== null)
        groups.push({
          key: spec.key,
          teamId: spec.teamId,
          managerId: spec.managerId,
          memberIds: spec.ids,
          labelLines: spec.labelLines,
          headerHeight: spec.headerHeight,
          x,
          y: top,
          width: CARD_WIDTH + PADDING * 2,
          height: spec.height,
        });
      let memberTop = top + spec.headerHeight;
      for (const id of spec.ids) {
        const node = nodesById.get(id)!;
        node.x = x + PADDING;
        node.y = memberTop + (heights.get(id)! - node.height) / 2;
        maxX = Math.max(maxX, x + CARD_WIDTH + PADDING * 2);
        const children = childSpecs.get(id)!;
        if (children.length)
          queue.push({
            specs: children,
            depth: depth + 1,
            y: memberTop + (heights.get(id)! - forestHeight(children)) / 2,
          });
        memberTop += heights.get(id)! + GAP;
      }
      top += spec.height + GAP;
    }
  }
  const nodes = people.map((p) => nodesById.get(p.id)!);
  const edges = people.flatMap((p) => {
    const source = p.lineManagerId === null ? undefined : nodesById.get(p.lineManagerId);
    if (!source) return [];
    const target = nodesById.get(p.id)!;
    const start = source.x + source.width;
    return [
      {
        source: source.id,
        target: target.id,
        path: `M ${start} ${source.y + source.height / 2} H ${start + 44} V ${target.y + target.height / 2} H ${target.x}`,
      },
    ];
  });
  groups.sort((a, b) => (a.managerId ?? -1) - (b.managerId ?? -1) || a.teamId - b.teamId);
  return {
    nodes,
    groups,
    edges,
    width: Math.max(320, maxX + GAP),
    height: Math.max(120, forestHeight(rootSpecs) + GAP * 2),
  };
}

export function searchOrg(index: OrgIndex, query: string | null): OrgDirectoryPerson[] {
  const tokens = (query ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return index.people.filter((p) => {
    const text =
      `${p.firstName} ${p.lastName} ${p.namecode ?? ""} ${p.title ?? ""} ${p.teamName ?? ""}`
        .normalize("NFKC")
        .toLocaleLowerCase();
    return tokens.every((token) => text.includes(token));
  });
}

export function orgPath(index: OrgIndex, id: number): number[] {
  const path: number[] = [];
  let current = index.byId.get(id);
  while (current) {
    path.push(current.id);
    current = current.lineManagerId === null ? undefined : index.byId.get(current.lineManagerId);
  }
  return path.reverse();
}

export function visiblePeople(index: OrgIndex, view: OrgView): OrgDirectoryPerson[] {
  const result: OrgDirectoryPerson[] = [];
  const pending = (view.focusId === null ? [...index.roots] : [view.focusId]).reverse();
  while (pending.length) {
    const id = pending.pop()!;
    const p = index.byId.get(id);
    if (!p) continue;
    result.push(p);
    if (!view.collapsed.has(id)) {
      const children = index.children.get(id) ?? [];
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
    }
  }
  return result;
}

export function branchIds(index: OrgIndex, id: number): number[] {
  return visiblePeople(index, { focusId: id, collapsed: new Set() }).map((p) => p.id);
}

export function initialCollapsedIds(index: OrgIndex): Set<number> {
  const roots = new Set(index.roots);
  return new Set([...index.children.keys()].filter((id) => !roots.has(id)));
}

export function revealPerson(index: OrgIndex, view: OrgView, id: number): OrgView {
  const path = orgPath(index, id);
  const collapsed = new Set(view.collapsed);
  for (const ancestor of path.slice(0, -1)) collapsed.delete(ancestor);
  return {
    focusId: view.focusId !== null && !path.includes(view.focusId) ? null : view.focusId,
    collapsed,
  };
}

export type OrgPalette = {
  background: string;
  surface: string;
  text: string;
  muted: string;
  primary: string;
  separator: string;
};
export type OrgExportOptions = {
  view: OrgView;
  selectedId: number | null;
  scope: "expanded" | "full-branch";
  revision: number;
  generatedAt: string;
  palette?: Partial<OrgPalette>;
};
const DEFAULT_PALETTE: OrgPalette = {
  background: "#f5f6f8",
  surface: "#ffffff",
  text: "#182235",
  muted: "#526074",
  primary: "#2563eb",
  separator: "#778399",
};

function xml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, "")
    .replace(
      /[&<>"']/g,
      (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!
    );
}

/** Standalone native-vector document, based on the same immutable directory and layout as the screen.
 * Pan/zoom is a viewport operation: expanded-view export includes every expanded card, not a pixel crop.
 */
export function exportOrgSvg(index: OrgIndex, options: OrgExportOptions): string {
  if (
    options.scope === "full-branch" &&
    (options.selectedId === null || !index.byId.has(options.selectedId))
  ) {
    throw new Error("Select an employee for full selected branch export.");
  }
  const view =
    options.scope === "full-branch"
      ? { focusId: options.selectedId, collapsed: new Set<number>() }
      : options.view;
  const layout = layoutOrg(index, view);
  const palette = { ...DEFAULT_PALETTE };
  for (const key of Object.keys(palette) as (keyof OrgPalette)[]) {
    const candidate = options.palette?.[key]?.trim();
    // Never permit URLs, CSS variables, markup or arbitrary CSS in portable attributes.
    if (candidate && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/i.test(candidate))
      palette[key] = candidate;
  }
  const selected = options.selectedId === null ? undefined : index.byId.get(options.selectedId);
  const scopePerson = view.focusId === null ? undefined : index.byId.get(view.focusId);
  const title = options.scope === "expanded" ? "Current expanded view" : "Full selected branch";
  const width = Math.max(800, layout.width);
  const captions = [
    "Org - " + title,
    `Scope: ${scopePerson ? `${scopePerson.firstName} ${scopePerson.lastName}` : "Company"} · ${layout.nodes.length} employees`,
    `Revision ${options.revision} · ${options.generatedAt}`,
    ...(selected
      ? [
          `Selected path: ${orgPath(index, selected.id)
            .map((id) => {
              const p = index.byId.get(id)!;
              return `${p.firstName} ${p.lastName}`;
            })
            .join(" → ")}`,
        ]
      : []),
    "Team boxes group colleagues with the same team and manager; lines connect actual employees.",
  ].flatMap((text) => wrapText(text, width - 40));
  const headerHeight = captions.length * 20 + 28;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${layout.height + headerHeight}" viewBox="0 0 ${width} ${layout.height + headerHeight}">`,
    `<title>${xml("Org - " + title)}</title><desc>${xml(`${layout.nodes.length} employees. Revision ${options.revision}. ${options.generatedAt}`)}</desc>`,
    `<rect width="100%" height="100%" fill="${palette.background}"/>`,
    `<g font-family="sans-serif" font-size="12" fill="${palette.text}">`,
    ...captions.map(
      (text, i) =>
        `<text x="20" y="${24 + i * 20}"${i === 0 ? ' font-size="16" font-weight="700"' : ""}>${xml(text)}</text>`
    ),
    `<g transform="translate(0 ${headerHeight})">`,
  ];
  for (const group of layout.groups) {
    parts.push(
      `<g data-team-key="${group.key}"><rect x="${group.x}" y="${group.y}" width="${group.width}" height="${group.height}" rx="12" fill="${palette.background}" stroke="${palette.separator}" stroke-dasharray="5 3"/>`
    );
    group.labelLines.forEach((text, i) =>
      parts.push(
        `<text x="${group.x + 12}" y="${group.y + 24 + i * 18}" font-weight="700" fill="${palette.text}">${xml(text)}</text>`
      )
    );
    parts.push("</g>");
  }
  for (const edge of layout.edges)
    parts.push(
      `<path data-source="${edge.source}" data-target="${edge.target}" d="${edge.path}" fill="none" stroke="${palette.separator}" stroke-width="1.5"/>`
    );
  for (const node of layout.nodes) {
    const selected = node.id === options.selectedId;
    parts.push(
      `<g data-person-id="${node.id}" data-selected="${selected}"><title>${xml(node.label)}</title>`,
      `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="8" fill="${palette.surface}" stroke="${selected ? palette.primary : palette.separator}" stroke-width="${selected ? 3 : 1}"${node.disabled ? ' stroke-dasharray="4 3"' : ""}/>`
    );
    node.lines.forEach((line, i) =>
      parts.push(
        `<text x="${node.x + 12}" y="${node.y + 24 + i * 18}" fill="${palette.text}"${line.kind === "name" ? ' font-size="14" font-weight="700"' : ""}>${xml(line.text)}</text>`
      )
    );
    if (node.childCount)
      parts.push(
        `<text x="${node.x + 12}" y="${node.y + node.height - 12}" fill="${palette.text}">${node.collapsed ? "Collapsed" : "Expanded"} · ${node.childCount} direct reports</text>`
      );
    parts.push("</g>");
  }
  parts.push("</g></g></svg>");
  return parts.join("\n");
}

/** Copy the explicit directory whitelist; never spread a server record into a chart. */
export function createOrgIndex(rows: readonly OrgDirectoryPerson[]): OrgIndex {
  const people = rows.map((p) => ({
    id: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    namecode: p.namecode,
    title: p.title,
    teamId: p.teamId,
    teamName: p.teamName,
    lineManagerId: p.lineManagerId,
    orgUnitId: p.orgUnitId,
    orgUnitName: p.orgUnitName,
    disabled: p.disabled,
  }));
  const byId = new Map(people.map((p) => [p.id, p]));
  if (byId.size !== people.length)
    throw new Error("Duplicate employee IDs in organisation directory.");
  const done = new Set<number>();
  for (const person of people) {
    const path = new Set<number>();
    let id: number | null = person.id;
    while (id !== null && byId.has(id) && !done.has(id)) {
      if (path.has(id)) throw new Error("Reporting cycle in organisation directory.");
      path.add(id);
      id = byId.get(id)!.lineManagerId;
    }
    for (const visited of path) done.add(visited);
  }
  const children = new Map<number, number[]>();
  const roots: number[] = [];
  for (const p of people) {
    if (p.lineManagerId === null || !byId.has(p.lineManagerId)) roots.push(p.id);
    else {
      const siblings = children.get(p.lineManagerId) ?? [];
      siblings.push(p.id);
      children.set(p.lineManagerId, siblings);
    }
  }
  return { people, byId, children, roots };
}
