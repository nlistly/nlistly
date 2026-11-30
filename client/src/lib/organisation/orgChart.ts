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
export type OrgTextMetrics = {
  fontFamily: string;
  letterSpacing: number;
  measure: (text: string, kind: "name" | "detail" | "team") => number;
};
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

const CARD_WIDTH = 216;
const PADDING = 8;
const GAP = 12;
const COLUMN = 272;

function glyphWidth(char: string): number {
  if (/\p{Mark}/u.test(char)) return 0;
  if (/[MWmw@%&]/u.test(char) || /[^\u0000-\u024f]/u.test(char)) return 14;
  return /[A-Z]/u.test(char) ? 10 : 8;
}

function wrapText(
  text: string,
  width = CARD_WIDTH - PADDING * 2,
  measure = (value: string) => Array.from(value).reduce((sum, char) => sum + glyphWidth(char), 0)
): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/u).filter(Boolean)) {
    if (line && measure(`${line} ${word}`) <= width) {
      line += ` ${word}`;
      continue;
    }
    if (line) {
      lines.push(line);
      line = "";
    }
    for (const char of Array.from(word)) {
      if (line && measure(line + char) > width) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : ["-"];
}

/** Compound boxes include same-team reporting chains and same-manager peers.
 * Each reporting level gets its own column with reports stacked vertically;
 * other-team branches start beyond the containing box.
 * Both sizing and placement are iterative, including for very deep trees.
 */
export function layoutOrg(index: OrgIndex, view: OrgView, textMetrics?: OrgTextMetrics): OrgLayout {
  const people = visiblePeople(index, view);
  const wrap = (text: string, kind: "name" | "detail" | "team") =>
    wrapText(
      text,
      CARD_WIDTH - PADDING * 2,
      textMetrics ? (value) => textMetrics.measure(value, kind) : undefined
    );
  const nodesById = new Map<number, OrgNode>();
  const heights = new Map<number, number>();
  type Spec = {
    ids: number[];
    roots: number[];
    key: string;
    teamId: number | null;
    managerId: number | null;
    labelLines: string[];
    headerHeight: number;
    height: number;
    width: number;
  };
  type Branch = { id: number } | { spec: Spec };
  const branches = new Map<number, Branch[]>();
  const localDepth = new Map<number, number>();
  const specsByKey = new Map<string, Spec>();
  const specByPerson = new Map<number, Spec>();
  const childSpecs = new Map<number, Spec[]>();
  const rootSpecs: Spec[] = [];
  const forestHeight = (specs: Spec[]) =>
    specs.reduce((sum, spec) => sum + spec.height, 0) + Math.max(0, specs.length - 1) * GAP;
  for (const p of people) {
    const parent = p.lineManagerId === null ? undefined : specByPerson.get(p.lineManagerId);
    const key =
      p.teamId === null
        ? `person:${p.id}`
        : parent?.teamId === p.teamId
          ? parent.key
          : `team:${p.teamId}:manager:${p.lineManagerId ?? "root"}`;
    let spec = specsByKey.get(key);
    if (!spec) {
      const labelLines = p.teamId === null ? [] : wrap(p.teamName || `Team #${p.teamId}`, "team");
      spec = {
        ids: [],
        roots: [],
        key,
        teamId: p.teamId,
        managerId: p.lineManagerId,
        labelLines,
        headerHeight: labelLines.length ? labelLines.length * 16 + PADDING * 2 : 0,
        height: 0,
        width: CARD_WIDTH + PADDING * 2 + 44,
      };
      specsByKey.set(key, spec);
      if (parent) {
        const siblings = childSpecs.get(p.lineManagerId!) ?? [];
        siblings.push(spec);
        childSpecs.set(p.lineManagerId!, siblings);
      } else rootSpecs.push(spec);
    }
    spec.ids.push(p.id);
    specByPerson.set(p.id, spec);
    const depth = parent === spec ? localDepth.get(p.lineManagerId!)! + 1 : 0;
    localDepth.set(p.id, depth);
    if (parent !== spec) spec.roots.push(p.id);
    spec.width = Math.max(spec.width, depth * COLUMN + CARD_WIDTH + PADDING * 2 + 44);
    const label = `${p.firstName} ${p.lastName}`.trim();
    const lines: OrgLine[] = wrap(label, "name").map((text) => ({ text, kind: "name" }));
    for (const detail of [p.namecode, p.title || "No title", p.disabled ? "Inactive" : null]) {
      if (detail)
        lines.push(...wrap(detail, "detail").map((text) => ({ text, kind: "detail" as const })));
    }
    const childCount = index.children.get(p.id)?.length ?? 0;
    const height = lines.length * 16 + PADDING * 2 + (childCount ? 28 : 0);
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
  }
  for (const p of people) {
    const seen = new Set<Spec>();
    const children: Branch[] = [];
    for (const id of index.children.get(p.id) ?? []) {
      const spec = specByPerson.get(id);
      if (!spec) continue;
      if (spec === specByPerson.get(p.id)) children.push({ id });
      else if (!seen.has(spec)) {
        children.push({ spec });
        seen.add(spec);
      }
    }
    branches.set(p.id, children);
  }
  const branchHeight = (branch: Branch) =>
    "id" in branch ? heights.get(branch.id)! : branch.spec.height;
  const childrenHeight = (id: number) => {
    const children = branches.get(id)!;
    return (
      children.reduce((sum, branch) => sum + branchHeight(branch), 0) +
      Math.max(0, children.length - 1) * GAP
    );
  };
  // A compound can gain a later sibling after its first descendant was visited.
  // Size the actual compound forest postorder, not map insertion order.
  const ordered: Spec[] = [...rootSpecs];
  for (let i = 0; i < ordered.length; i++)
    for (const id of ordered[i]!.ids) ordered.push(...(childSpecs.get(id) ?? []));
  for (let i = ordered.length - 1; i >= 0; i--) {
    const spec = ordered[i]!;
    for (let j = spec.ids.length - 1; j >= 0; j--) {
      const id = spec.ids[j]!;
      heights.set(id, Math.max(nodesById.get(id)!.height, childrenHeight(id)));
    }
    spec.height =
      spec.roots.reduce((sum, id) => sum + heights.get(id)!, 0) +
      GAP * (spec.roots.length - 1) +
      spec.headerHeight +
      (spec.teamId === null ? 0 : PADDING);
  }
  const groups: OrgGroup[] = [];
  const queue = [{ specs: rootSpecs, x: GAP, y: GAP }];
  let maxX = 0;
  for (let q = 0; q < queue.length; q++) {
    const { specs, x, y } = queue[q]!;
    let top = y;
    for (const spec of specs) {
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
          width: spec.width,
          height: spec.height,
        });
      let memberTop = top + spec.headerHeight;
      const members: { id: number; y: number }[] = [];
      for (const id of spec.roots) {
        members.push({ id, y: memberTop });
        memberTop += heights.get(id)! + GAP;
      }
      maxX = Math.max(maxX, x + spec.width);
      for (let m = 0; m < members.length; m++) {
        const { id, y: memberY } = members[m]!;
        const node = nodesById.get(id)!;
        node.x = x + PADDING + localDepth.get(id)! * COLUMN;
        node.y = memberY + (heights.get(id)! - node.height) / 2;
        let childTop = memberY + (heights.get(id)! - childrenHeight(id)) / 2;
        for (const branch of branches.get(id)!) {
          if ("id" in branch) members.push({ id: branch.id, y: childTop });
          else queue.push({ specs: [branch.spec], x: x + spec.width + 44, y: childTop });
          childTop += branchHeight(branch) + GAP;
        }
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
        path: `M ${start} ${source.y + source.height / 2} H ${start + 32} V ${target.y + target.height / 2} H ${target.x}`,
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
  textMetrics?: OrgTextMetrics;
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
  const layout = layoutOrg(index, view, options.textMetrics);
  const palette = { ...DEFAULT_PALETTE };
  for (const key of Object.keys(palette) as (keyof OrgPalette)[]) {
    const candidate = options.palette?.[key]?.trim();
    // Never permit URLs, CSS variables, markup or arbitrary CSS in portable attributes.
    if (candidate && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/i.test(candidate))
      palette[key] = candidate;
  }
  const title = options.scope === "expanded" ? "Current expanded view" : "Full selected branch";
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}">`,
    `<title>${xml("Org - " + title)}</title><desc>${xml(`${layout.nodes.length} employees. Revision ${options.revision}. ${options.generatedAt}`)}</desc>`,
    `<rect width="100%" height="100%" fill="${palette.background}"/>`,
    `<g font-family="${xml(options.textMetrics?.fontFamily ?? "sans-serif")}" letter-spacing="${Number.isFinite(options.textMetrics?.letterSpacing) ? options.textMetrics!.letterSpacing : 0}" font-size="12" fill="${palette.text}">`,
  ];
  for (const group of layout.groups) {
    parts.push(
      `<g data-team-key="${group.key}"><rect x="${group.x}" y="${group.y}" width="${group.width}" height="${group.height}" rx="12" fill="${palette.background}" stroke="${palette.separator}" stroke-dasharray="5 3"/>`
    );
    group.labelLines.forEach((text, i) =>
      parts.push(
        `<text x="${group.x + 8}" y="${group.y + 20 + i * 16}" font-weight="700" fill="${palette.text}">${xml(text)}</text>`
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
        `<text x="${node.x + 8}" y="${node.y + 20 + i * 16}" fill="${palette.text}"${line.kind === "name" ? ' font-size="14" font-weight="700"' : ""}>${xml(line.text)}</text>`
      )
    );
    if (node.childCount)
      parts.push(
        `<text x="${node.x + 8}" y="${node.y + node.height - 12}" font-size="11" fill="${palette.text}">${node.collapsed ? "Collapsed" : "Expanded"} · ${node.childCount} direct reports</text>`
      );
    parts.push("</g>");
  }
  parts.push("</g></svg>");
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
