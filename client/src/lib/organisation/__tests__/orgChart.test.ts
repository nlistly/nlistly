import { describe, expect, it } from "vitest";
import { person, syntheticOrg } from "./orgFixtures";
import {
  branchIds,
  createOrgIndex,
  exportOrgSvg,
  initialCollapsedIds,
  layoutOrg,
  orgPath,
  revealPerson,
  searchOrg,
  visiblePeople,
} from "../orgChart";

describe("Org scale and geometry fixtures", () => {
  it("wraps the reported title by its measured font width, not estimated character widths", () => {
    const title = "Senior Software Team Leader";
    const index = createOrgIndex([person(1, { firstName: "Hugo", lastName: "Santos", title })]);
    const view = { focusId: null, collapsed: new Set<number>() };
    const metrics = {
      fontFamily: '"Roboto", sans-serif',
      letterSpacing: 0,
      measure: (text: string) => (text === title ? 180 : Array.from(text).length * 7),
    };
    expect(layoutOrg(index, view, metrics).nodes[0]!.lines.map((line) => line.text)).toContain(
      title
    );
    const svg = exportOrgSvg(index, {
      view,
      selectedId: null,
      scope: "expanded",
      revision: 1,
      generatedAt: "fixture",
      textMetrics: metrics,
    });
    expect(svg).toContain(`>${title}</text>`);
    expect(svg).toContain('font-family="&quot;Roboto&quot;, sans-serif"');
    const wide = { ...metrics, measure: (text: string) => Array.from(text).length * 12 };
    expect(layoutOrg(index, view, wide).nodes[0]!.lines.map((line) => line.text)).not.toContain(
      title
    );
  });

  it("uses compact cards and column spacing without department labels in the chart or SVG", () => {
    const index = createOrgIndex([
      person(1, {
        teamId: 8,
        teamName: "Platform",
        title: "Manager",
        orgUnitName: "Hidden department",
      }),
      person(2, {
        teamId: 8,
        teamName: "Platform",
        title: "Engineer",
        lineManagerId: 1,
        orgUnitName: "Hidden department",
      }),
    ]);
    const view = { focusId: null, collapsed: new Set<number>() };
    const layout = layoutOrg(index, view);
    expect(layout.nodes[0]!.width).toBeLessThanOrEqual(216);
    expect(layout.nodes[0]!.height).toBeLessThanOrEqual(100);
    expect(layout.nodes[1]!.x - layout.nodes[0]!.x).toBeLessThanOrEqual(280);
    expect(layout.nodes.flatMap((n) => n.lines).map((l) => l.text)).not.toContain(
      "Hidden department"
    );
    expect(
      exportOrgSvg(index, {
        view,
        selectedId: null,
        scope: "expanded",
        revision: 1,
        generatedAt: "fixture",
      })
    ).not.toContain("Hidden department");
  });

  it.each([1200, 1600])(
    "lays out and exports all %i fictional employees without clipping or truncation",
    (count) => {
      const start = performance.now();
      const index = createOrgIndex(syntheticOrg(count));
      const layout = layoutOrg(index, { focusId: null, collapsed: new Set() });
      expect(layout.nodes).toHaveLength(count);
      expect(layout.edges).toHaveLength(count - 2);
      expect(orgPath(index, 16)).toHaveLength(16);
      for (const node of layout.nodes) {
        expect(Number.isFinite(node.x + node.y + node.width + node.height)).toBe(true);
        expect(node.x + node.width).toBeLessThanOrEqual(layout.width);
        expect(node.y + node.height).toBeLessThanOrEqual(layout.height);
      }
      const columns = new Map<number, typeof layout.nodes>();
      for (const node of layout.nodes) columns.set(node.x, [...(columns.get(node.x) ?? []), node]);
      for (const nodes of columns.values()) {
        nodes.sort((a, b) => a.y - b.y);
        nodes
          .slice(1)
          .forEach((n, i) => expect(n.y).toBeGreaterThanOrEqual(nodes[i]!.y + nodes[i]!.height));
      }
      const svg = exportOrgSvg(index, {
        view: { focusId: null, collapsed: new Set() },
        selectedId: null,
        scope: "expanded",
        revision: 1,
        generatedAt: "fixture",
      });
      expect(svg.match(/data-person-id=/g)).toHaveLength(count);
      expect(performance.now() - start).toBeLessThan(2500);
    }
  );

  it("retains long Unicode labels with finite native-text geometry and rejects active palette strings", () => {
    const long = "WWWW & 李🙂 ".repeat(20).trim();
    const index = createOrgIndex([
      person(1, { firstName: long, lastName: "", teamId: 1, teamName: long, title: long }),
    ]);
    const layout = layoutOrg(index, { focusId: null, collapsed: new Set() });
    const node = layout.nodes[0]!;
    expect(
      node.lines
        .filter((line) => line.kind === "name")
        .map((line) => line.text)
        .join(" ")
        .replace(/\s+/g, " ")
    ).toBe(long);
    expect(node.lines.length).toBeGreaterThan(20);
    expect(node.y + node.height).toBeLessThan(layout.height);
    const svg = exportOrgSvg(index, {
      view: { focusId: null, collapsed: new Set() },
      selectedId: null,
      scope: "expanded",
      revision: 1,
      generatedAt: "fixture",
      palette: { primary: "url(https://bad)", text: '\" onload=\"bad' },
    });
    expect(svg).not.toMatch(/https:|onload=/);
    expect(
      new DOMParser().parseFromString(svg, "image/svg+xml").querySelector("parsererror")
    ).toBeNull();
  });

  it("walks a 1600-level chain without recursion limits", () => {
    const index = createOrgIndex(
      Array.from({ length: 1600 }, (_, i) => person(i + 1, { lineManagerId: i || null }))
    );
    expect(layoutOrg(index, { focusId: null, collapsed: new Set() }).nodes).toHaveLength(1600);
    expect(orgPath(index, 1600)).toHaveLength(1600);
  });
});

describe("Org portable vector export", () => {
  it.each(["expanded", "full-branch"] as const)(
    "exports only chart content with no summary or reserved header space for %s",
    (scope) => {
      const index = createOrgIndex([
        person(1, { teamId: 5, teamName: "Delivery" }),
        person(2, { teamId: 5, teamName: "Delivery", lineManagerId: 1 }),
        person(3, { teamId: 5, teamName: "Delivery", lineManagerId: 2 }),
      ]);
      const view = { focusId: null, collapsed: new Set([2]) };
      const layout = layoutOrg(
        index,
        scope === "expanded" ? view : { focusId: 2, collapsed: new Set() }
      );
      const doc = new DOMParser().parseFromString(
        exportOrgSvg(index, {
          view,
          selectedId: 2,
          scope,
          revision: 9,
          generatedAt: "fixture",
        }),
        "image/svg+xml"
      );
      const labels = [...doc.querySelectorAll("text")];
      expect(labels.length).toBeGreaterThan(0);
      expect(labels.every((label) => label.closest("[data-person-id], [data-team-key]"))).toBe(
        true
      );
      expect(doc.querySelector('[transform^="translate"]')).toBeNull();
      expect(Number(doc.documentElement.getAttribute("width"))).toBe(layout.width);
      expect(Number(doc.documentElement.getAttribute("height"))).toBe(layout.height);
      expect(doc.querySelector("desc")?.textContent).toContain("Revision 9");
    }
  );

  it("uses full-contrast text ink for small labels while keeping the selection accent decorative", () => {
    const index = createOrgIndex([
      person(1, { teamId: 5, teamName: "Delivery", title: "Manager" }),
      person(2, { lineManagerId: 1, teamId: 5, teamName: "Delivery" }),
    ]);
    const svg = exportOrgSvg(index, {
      view: { focusId: null, collapsed: new Set() },
      selectedId: 1,
      scope: "expanded",
      revision: 1,
      generatedAt: "fixture",
      palette: {
        background: "#f7f8fa",
        surface: "#f7f8fa",
        text: "#322e47",
        primary: "#c0529e",
        muted: "#77758b",
      },
    });
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const labels = [...doc.querySelectorAll("g[data-team-key] text, g[data-person-id] text")];
    expect(labels.length).toBeGreaterThan(3);
    expect(labels.every((label) => label.getAttribute("fill") === "#322e47")).toBe(true);
    expect(doc.querySelector('[data-person-id="1"] rect')?.getAttribute("stroke")).toBe("#c0529e");
  });

  it("exports exactly the expanded scope or explicitly the full selected branch from one snapshot, escaping all text", () => {
    const unsafe = `Zoë 李 & <R&D> \"O'Neil\"`;
    const index = createOrgIndex([
      person(1),
      person(2, { lineManagerId: 1, firstName: unsafe, teamId: 5, teamName: unsafe }),
      person(3, { lineManagerId: 2 }),
      person(4),
    ]);
    const options = {
      view: { focusId: 1, collapsed: new Set([2]) },
      selectedId: 2,
      revision: 9,
      generatedAt: "2026-11-12T00:00:00Z",
    };
    const expanded = exportOrgSvg(index, { ...options, scope: "expanded" });
    const full = exportOrgSvg(index, { ...options, scope: "full-branch" });
    for (const svg of [expanded, full]) {
      const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
      expect(doc.querySelector("parsererror")).toBeNull();
      expect(doc.querySelector("svg")?.namespaceURI).toBe("http://www.w3.org/2000/svg");
      expect(doc.querySelectorAll("foreignObject, script, image, use, style, a")).toHaveLength(0);
      expect(svg).not.toMatch(/(?:href=|url\(|onload=|PRIVATE|securityRole|email|awards)/i);
      expect(doc.querySelector('[data-person-id="2"]')?.textContent).toContain(unsafe);
      expect(doc.querySelector('[data-person-id="2"]')?.getAttribute("data-selected")).toBe("true");
      expect(doc.documentElement.textContent).toContain("Revision 9");
      expect(doc.querySelectorAll("rect").length).toBeGreaterThan(1);
      expect(doc.querySelectorAll("text").length).toBeGreaterThan(1);
    }
    const parse = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml");
    expect(
      [...parse(expanded).querySelectorAll("[data-person-id]")].map((n) =>
        n.getAttribute("data-person-id")
      )
    ).toEqual(["1", "2"]);
    expect(
      [...parse(full).querySelectorAll("[data-person-id]")].map((n) =>
        n.getAttribute("data-person-id")
      )
    ).toEqual(["2", "3"]);
    expect(parse(expanded).documentElement.textContent).toContain("Current expanded view");
    expect(parse(full).documentElement.textContent).toContain("Full selected branch");
    expect(() =>
      exportOrgSvg(index, { ...options, selectedId: null, scope: "full-branch" })
    ).toThrow(/select/i);
  });
});

describe("Org compound layout", () => {
  it("gives same-team managers their own column before stacked reports inside the team box", () => {
    const team = { teamId: 8, teamName: "Platform" };
    const index = createOrgIndex([
      person(1, team),
      person(2, { ...team, lineManagerId: 1 }),
      person(3, { ...team, lineManagerId: 1 }),
      person(4, { ...team, lineManagerId: 2 }),
      person(5, { lineManagerId: 1, teamId: 9, teamName: "Operations" }),
    ]);
    const layout = layoutOrg(index, { focusId: null, collapsed: new Set() });
    const node = (id: number) => layout.nodes.find((n) => n.id === id)!;
    expect(layout.groups.find((g) => g.teamId === 8)!.memberIds).toEqual([1, 2, 4, 3]);
    for (const [manager, report] of [
      [1, 2],
      [1, 3],
      [2, 4],
    ]) {
      expect(node(manager!).x + node(manager!).width).toBeLessThan(node(report!).x);
      expect(layout.edges.find((e) => e.source === manager && e.target === report)!.path).toMatch(
        new RegExp(`H ${node(report!).x}$`)
      );
    }
    expect(node(2).x).toBe(node(3).x);
    expect(node(2).y + node(2).height).toBeLessThan(node(3).y);
    const group = layout.groups.find((g) => g.teamId === 8)!;
    expect(node(5).x).toBeGreaterThan(group.x + group.width);
    for (const id of group.memberIds) {
      expect(node(id).x).toBeGreaterThan(group.x);
      expect(node(id).x + node(id).width).toBeLessThan(group.x + group.width);
      expect(node(id).y).toBeGreaterThanOrEqual(group.y + group.headerHeight);
      expect(node(id).y + node(id).height).toBeLessThan(group.y + group.height);
    }
    const doc = new DOMParser().parseFromString(
      exportOrgSvg(index, {
        view: { focusId: null, collapsed: new Set() },
        selectedId: 1,
        scope: "expanded",
        revision: 1,
        generatedAt: "fixture",
      }),
      "image/svg+xml"
    );
    for (const person of layout.nodes) {
      const rect = doc.querySelector(`[data-person-id="${person.id}"] rect`)!;
      expect(Number(rect.getAttribute("x"))).toBe(person.x);
      expect(Number(rect.getAttribute("y"))).toBe(person.y);
    }
  });

  it("keeps same-team chains together across expansion, focused branches and SVG export", () => {
    const team = { teamId: 8, teamName: "Platform" };
    const index = createOrgIndex([
      person(1, team),
      person(2, { ...team, lineManagerId: 1 }),
      person(3, { ...team, lineManagerId: 2 }),
      person(4, { lineManagerId: 2, teamId: 9, teamName: "Operations" }),
      person(5, { ...team, lineManagerId: 4 }),
      person(6, { lineManagerId: 3 }),
    ]);
    for (const [focusId, collapsed, expected] of [
      [null, new Set<number>(), [[1, 2, 3], [4], [5]]],
      [null, new Set([2]), [[1, 2]]],
      [2, new Set<number>(), [[2, 3], [4], [5]]],
    ] as const) {
      const view = { focusId, collapsed };
      const layout = layoutOrg(index, view);
      expect(layout.groups.map((g) => g.memberIds)).toEqual(expected);
      for (const group of layout.groups)
        for (const node of layout.nodes) {
          const inside =
            node.x >= group.x &&
            node.x + node.width <= group.x + group.width &&
            node.y >= group.y + group.headerHeight &&
            node.y + node.height <= group.y + group.height;
          expect(inside).toBe(group.memberIds.includes(node.id));
        }
      const doc = new DOMParser().parseFromString(
        exportOrgSvg(index, {
          view,
          selectedId: focusId,
          scope: "expanded",
          revision: 1,
          generatedAt: "fixture",
        }),
        "image/svg+xml"
      );
      expect(doc.querySelector("parsererror")).toBeNull();
      expect(
        [...doc.querySelectorAll("[data-team-key]")].map((g) => g.getAttribute("data-team-key"))
      ).toEqual(layout.groups.map((g) => g.key));
      expect(doc.querySelectorAll("[data-person-id]")).toHaveLength(layout.nodes.length);
    }
  });

  it("includes same-team managers and reports in one box without merging unrelated reporting branches", () => {
    const index = createOrgIndex([
      person(1),
      person(2, { lineManagerId: 1, teamId: 7, teamName: "R&D" }),
      person(3, { lineManagerId: 1, teamId: 7, teamName: "R&D" }),
      person(4, { lineManagerId: 2, teamId: 7, teamName: "R&D" }),
      person(5, { lineManagerId: 3 }),
      person(6),
      person(7, { lineManagerId: 6, teamId: 7, teamName: "R&D" }),
    ]);
    const layout = layoutOrg(index, { focusId: null, collapsed: new Set() });
    expect(layout.nodes).toHaveLength(7);
    expect(layout.groups.map((g) => [g.teamId, g.managerId, g.memberIds])).toEqual([
      [7, 1, [2, 4, 3]],
      [7, 6, [7]],
    ]);
    expect(layout.edges.map((e) => [e.source, e.target]).sort()).toEqual([
      [1, 2],
      [1, 3],
      [2, 4],
      [3, 5],
      [6, 7],
    ]);
    for (const group of layout.groups) {
      for (const id of group.memberIds) {
        const node = layout.nodes.find((n) => n.id === id)!;
        expect(node.x).toBeGreaterThan(group.x);
        expect(node.x + node.width).toBeLessThan(group.x + group.width);
        expect(node.y).toBeGreaterThanOrEqual(group.y + group.headerHeight);
        expect(node.y + node.height).toBeLessThan(group.y + group.height);
      }
    }
    for (const a of layout.nodes)
      for (const b of layout.nodes) {
        if (a.id >= b.id) continue;
        expect(
          a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y
        ).toBe(true);
      }
    for (const edge of layout.edges) {
      const from = layout.nodes.find((n) => n.id === edge.source)!;
      const to = layout.nodes.find((n) => n.id === edge.target)!;
      expect(edge.path).toContain(`M ${from.x + from.width} ${from.y + from.height / 2}`);
      expect(edge.path.endsWith(`H ${from.x === to.x ? to.x + to.width : to.x}`)).toBe(true);
    }
    expect(
      layoutOrg(index, { focusId: 2, collapsed: new Set([2]) }).nodes.map((n) => n.id)
    ).toEqual([2]);
  });
});

describe("Org discovery and view selection", () => {
  it("finds company-wide basic fields and exposes the real path through 14 levels, preserving unrelated collapse", () => {
    const rows = Array.from({ length: 14 }, (_, i) => person(i + 1, { lineManagerId: i || null }));
    rows[13] = person(14, {
      lineManagerId: 13,
      firstName: "Zoë",
      lastName: "李",
      namecode: "ZX14",
      title: "R&D Engineer",
      teamId: 5,
      teamName: "Platform",
    });
    const index = createOrgIndex([...rows, person(20), person(21, { lineManagerId: 20 })]);
    for (const query of ["zoë", "李", "zx14", "r&d engineer", "platform", "Zoë 李"]) {
      expect(searchOrg(index, query).map((p) => p.id)).toEqual([14]);
    }
    expect(searchOrg(index, "unmatched")).toEqual([]);
    expect(searchOrg(index, null)).toHaveLength(16);
    const collapsed = initialCollapsedIds(index);
    expect(visiblePeople(index, { focusId: null, collapsed }).map((p) => p.id)).toEqual([
      1, 2, 20, 21,
    ]);
    const revealed = revealPerson(
      index,
      { focusId: 20, collapsed: new Set([...collapsed, 20]) },
      14
    );
    expect(revealed.focusId).toBeNull();
    expect(revealed.collapsed.has(20)).toBe(true);
    expect(orgPath(index, 14)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    expect(visiblePeople(index, revealed).map((p) => p.id)).toContain(14);
    expect(branchIds(index, 10)).toEqual([10, 11, 12, 13, 14]);
    expect(
      visiblePeople(index, { focusId: 10, collapsed: new Set([11]) }).map((p) => p.id)
    ).toEqual([10, 11]);
    expect(visiblePeople(index, { focusId: 10, collapsed: new Set() }).map((p) => p.id)).toEqual([
      10, 11, 12, 13, 14,
    ]);
    expect(orgPath(index, 999)).toEqual([]);
  });
});

describe("Org basic-directory boundary", () => {
  it("rejects duplicate IDs and cycles explicitly instead of silently dropping people", () => {
    expect(() => createOrgIndex([person(1), person(1)])).toThrow(/duplicate/i);
    expect(() =>
      createOrgIndex([person(1, { lineManagerId: 2 }), person(2, { lineManagerId: 1 })])
    ).toThrow(/cycle/i);
    expect(() => createOrgIndex([person(1, { lineManagerId: 1 })])).toThrow(/cycle/i);
  });
  it("preserves real reporting facts and inactive connectors, never retaining private payload fields", () => {
    const rows = [
      person(1, { disabled: true }),
      person(2, { lineManagerId: 1 }),
      person(3),
      person(4, { lineManagerId: 999 }),
    ];
    const index = createOrgIndex(
      rows.map((row) => ({ ...row, email: "PRIVATE", securityRole: "admin", awards: ["SECRET"] }))
    );
    expect(index.people).toHaveLength(4);
    expect(index.roots).toEqual([1, 3, 4]);
    expect(index.children.get(1)).toEqual([2]);
    expect(index.byId.get(1)?.disabled).toBe(true);
    expect(index.byId.get(4)?.lineManagerId).toBe(999);
    expect(index.byId.get(2)?.title).toBeNull();
    expect(JSON.stringify(index.people)).not.toMatch(/PRIVATE|SECRET|securityRole|email|awards/);
    rows[0]!.firstName = "Mutated after snapshot";
    expect(index.byId.get(1)?.firstName).toBe("Person 1");
  });
});
