import { describe, expect, it } from "vitest";
import type {
  FrameworkSnapshot,
  HistoricalImportContext,
  HistoricalSourceRow,
} from "@nlistly/shared";
import { defaultHistoricalColumns, suggestHistoricalMapping } from "../historicalMapping";

const framework: FrameworkSnapshot = {
  competencyId: 10,
  competencyName: "Engineer",
  disciplineId: 2,
  disciplineName: "Software",
  scaleVersionId: 3,
  levels: [
    { rank: 1, label: "0" },
    { rank: 2, label: "Developing" },
  ],
  criteria: [
    {
      criterionId: 11,
      criterionRevision: 1,
      name: "Design",
      description: "",
      anchors: [],
      targetRank: 2,
    },
    {
      criterionId: 12,
      criterionRevision: 1,
      name: "Delivery",
      description: "",
      anchors: [],
      targetRank: 1,
    },
    {
      criterionId: 13,
      criterionRevision: 1,
      name: "Shared title",
      description: "",
      anchors: [],
      targetRank: 1,
    },
    {
      criterionId: 14,
      criterionRevision: 1,
      name: "Shared title",
      description: "",
      anchors: [],
      targetRank: 1,
    },
  ],
};
const criteria: HistoricalImportContext["criteria"] = [
  { id: 11, code: "DES", name: "Design", disciplineId: 2, scaleVersionId: 3 },
  { id: 99, code: "OTHER", name: "Other framework", disciplineId: 2, scaleVersionId: 99 },
];
const row = (
  code: string,
  title: string,
  selfScore: string | null = null
): HistoricalSourceRow => ({
  row: 6,
  area: "Practice",
  code,
  title,
  selfScore,
  evidence: "private",
  assessorScore: null,
  notes: "",
});

describe("historical mapping suggestions", () => {
  it("maps a same-discipline, same-scale criterion outside the qualification instead of forcing exclusion", () => {
    const extra = {
      id: 100,
      code: "PM3_3",
      name: "Project objectives",
      disciplineId: 2,
      scaleVersionId: 3,
    };
    const result = suggestHistoricalMapping(
      [{ ...row("PM3_3", "Project objectives", "0"), assessorScore: "Developing" }],
      framework,
      [...criteria, extra]
    );
    expect(result.mapping.criteria.PM3_3).toBe(100);
    expect(result.mapping.levels).toEqual({ "0": 1, Developing: 2 });
    expect(result.warnings).toEqual([]);
  });

  it("preserves explicit unassessed mappings from profiles and reinspection while leaving null unmapped", () => {
    const profile = {
      columns: defaultHistoricalColumns(),
      criteria: { DES: 11 },
      levels: { "0": "unassessed" as const },
      excludedCodes: [],
    };
    const first = suggestHistoricalMapping(
      [row("DES", "Design", "0")],
      framework,
      criteria,
      undefined,
      profile
    );
    expect(first.mapping.levels["0"]).toBe("unassessed");
    expect(first.warnings).toEqual([]);
    const restored = suggestHistoricalMapping(
      [row("DES", "Design", "0")],
      framework,
      criteria,
      first.mapping
    );
    expect(restored.mapping.levels["0"]).toBe("unassessed");
    const cleared = suggestHistoricalMapping(
      [row("DES", "Design", "0")],
      framework,
      criteria,
      { ...first.mapping, levels: { "0": null } },
      profile
    );
    expect(cleared.mapping.levels["0"]).toBeNull();
    expect(cleared.warnings.length).toBeGreaterThan(0);
  });
  it("preserves literal source keys even when they are JavaScript prototype names", () => {
    const result = suggestHistoricalMapping(
      [row("__proto__", "Design", "__proto__")],
      { ...framework, levels: [{ rank: 1, label: "__proto__" }] },
      criteria
    );
    expect(Object.hasOwn(result.mapping.criteria, "__proto__")).toBe(true);
    expect(result.mapping.criteria["__proto__"]).toBe(11);
    expect(Object.hasOwn(result.mapping.levels, "__proto__")).toBe(true);
    expect(result.mapping.levels["__proto__"]).toBe(1);
  });
  it("maps source zero by exact label rather than numeric rank, retaining explicit nulls and rejecting foreign profile values", () => {
    const rows = [
      row("DES", "Design", "0"),
      { ...row("legacy", "Delivery", "2"), assessorScore: "Developing" },
    ];
    const first = suggestHistoricalMapping(rows, framework, criteria);
    expect(first.mapping.levels).toEqual({ "0": 1, "2": null, Developing: 2 });
    const previous = {
      ...first.mapping,
      criteria: { DES: null, legacy: 99 },
      levels: { "0": null, "2": 99, Developing: 2 },
      excludedCodes: ["legacy"],
    };
    const restored = suggestHistoricalMapping(rows, framework, criteria, previous);
    expect(restored.mapping.criteria).toEqual({ DES: null, legacy: null });
    expect(restored.mapping.levels).toEqual({ "0": null, "2": null, Developing: 2 });
    expect(restored.mapping.excludedCodes).toEqual(["legacy"]);
    expect(restored.warnings.join(" ")).toContain("not compatible");
    expect(previous.criteria.legacy).toBe(99);
  });
  it("HUI-02 restores unseen saved-profile keys after a current-row projection without replacing explicit edits or nulls", () => {
    const profile = {
      columns: { ...defaultHistoricalColumns(), code: "D", selfScore: "J", assessorScore: "K" },
      criteria: { LEGACY: 12, OMIT: null, FOREIGN: 99 },
      levels: { Developing: 1, ZeroText: 2, Ignored: null, Foreign: 99 },
      excludedCodes: ["OMIT"],
    };
    const projected = suggestHistoricalMapping(
      [row("DES", "Design", "0")],
      framework,
      criteria,
      profile
    ).mapping;
    projected.criteria.DES = null;
    projected.levels["0"] = 2;
    const restored = suggestHistoricalMapping(
      [
        row("LEGACY", "Design", "Developing"),
        { ...row("OMIT", "Design", "Ignored"), assessorScore: "ZeroText" },
        row("FOREIGN", "Design", "Foreign"),
        row("DES", "Design", "0"),
      ],
      { ...framework, levels: [...framework.levels, { rank: 3, label: "Ignored" }] },
      criteria,
      projected,
      profile
    );
    expect(restored.mapping.criteria).toEqual({ LEGACY: 12, OMIT: null, FOREIGN: null, DES: null });
    expect(restored.mapping.levels).toEqual({
      Developing: 1,
      ZeroText: 2,
      Ignored: null,
      Foreign: null,
      "0": 2,
    });
    expect(restored.mapping.columns).toEqual(profile.columns);
    expect(restored.mapping.excludedCodes).toEqual(["OMIT"]);
    expect(restored.warnings.join(" ")).toContain("not compatible");
    expect(profile.criteria.FOREIGN).toBe(99);
    expect(profile.levels.Foreign).toBe(99);
  });
  it("suggests only compatible criteria by exact code, then unique exact title, and discloses disagreement", () => {
    const result = suggestHistoricalMapping(
      [
        row("DES", "Different title"),
        row("legacy", "Delivery"),
        row("OTHER", "Other framework"),
        row("ambiguous", "Shared title"),
      ],
      framework,
      criteria
    );
    expect(result.mapping.criteria).toEqual({ DES: 11, legacy: 12, OTHER: null, ambiguous: null });
    expect(result.mapping.columns).toEqual(defaultHistoricalColumns());
    expect(result.warnings.join(" ")).toContain("DES");
    expect(result.warnings.join(" ")).toContain("title differs");
    expect(result.warnings.join(" ")).toContain(
      "OTHER: this code is in the catalogue but not compatible with the selected discipline and scale."
    );
    expect(result.warnings.join(" ")).toContain("ambiguous");
  });
  it("matches a case-only code difference before a title match, retaining literal source keys", () => {
    const result = suggestHistoricalMapping(
      [row("deS", "Delivery"), row("DＥS", "Legacy design"), row("DE-S", "Legacy design")],
      framework,
      criteria
    );
    expect(result.mapping.criteria).toEqual({ deS: 11, DＥS: null, "DE-S": null });
  });
  it("does not assign two included case variants of the same code to one criterion", () => {
    const rows = [row("DES", "Design"), row("des", "Design")];
    const both = suggestHistoricalMapping(rows, framework, criteria);
    expect(both.mapping.criteria).toEqual({ DES: 11, des: null });
    expect(both.warnings.join(" ")).toContain(
      "des: multiple included source codes differ only by case"
    );

    const onlyAlias = suggestHistoricalMapping(rows, framework, criteria, {
      columns: defaultHistoricalColumns(),
      criteria: {},
      levels: {},
      excludedCodes: ["DES"],
    });
    expect(onlyAlias.mapping.criteria.des).toBe(11);
  });
});
