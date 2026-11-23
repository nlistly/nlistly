import { describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import yauzl from "yauzl";
import { createZip } from "../csvArchive.js";
import { inspectHistoricalWorkbook, readHistoricalExpectations } from "../historicalWorkbook.js";
import { historicalWorkbook } from "../../../__tests__/fixtures/historicalWorkbookFixture.js";

async function editedArchive(edit: (entries: Map<string, string>) => void) {
  const bytes = await historicalWorkbook();
  const entries = await new Promise<Map<string, string>>((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) {
        reject(error);
        return;
      }
      const files = new Map<string, string>();
      zip.on("error", reject);
      zip.on("entry", (entry: yauzl.Entry) => {
        if (entry.fileName.endsWith("/")) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) {
            reject(error);
            return;
          }
          const chunks: Buffer[] = [];
          stream.on("error", reject);
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("end", () => {
            files.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            zip.readEntry();
          });
        });
      });
      zip.on("end", () => resolve(files));
      zip.readEntry();
    });
  });
  edit(entries);
  return createZip([...entries].map(([name, contents]) => ({ name, contents })));
}

async function rejectsBeforeLoad(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  const loader = vi.spyOn(Object.getPrototypeOf(book.xlsx) as typeof book.xlsx, "load");
  try {
    await expect(inspectHistoricalWorkbook("TEST.xlsx", bytes)).rejects.toThrow("supported");
    expect(loader).not.toHaveBeenCalled();
  } finally {
    loader.mockRestore();
  }
}

describe("historical workbook inspection", () => {
  it("reads only actual criterion rows, preserving zero, merged areas and both evidence streams", async () => {
    const result = await inspectHistoricalWorkbook(
      "TEST - 20240530 - worksheet.xlsx",
      await historicalWorkbook()
    );
    expect(result.namecode).toBe("TEST");
    expect(result.suggestedDate).toBe("2024-05-30");
    expect(result.suggestedQualification).toBe("SwSER");
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      row: 3,
      code: "EF01",
      selfScore: "0",
      assessorScore: "2",
      evidence: "Original evidence",
      notes: "20240531 - TESTLEAD - Historical note",
    });
    expect(result.rows[1]?.area).toBe("Foundational");
    expect(result.warnings.length).toBeGreaterThan(0);
  });
  it("reads hidden expectations, not adjacent formula match columns", async () => {
    const result = await readHistoricalExpectations(await historicalWorkbook());
    expect(result.qualifications.map((q) => q.name)).toEqual(["SwAssociate", "SwSER"]);
    expect(result.qualifications[0]?.targets).toEqual([
      { code: "EF01", target: 0 },
      { code: "SE09", target: 0 },
    ]);
    expect(result.criteria).toEqual([
      { code: "EF01", name: "Analytic Thinking", area: "Foundational" },
      { code: "SE09", name: "Interface Management", area: "Foundational" },
    ]);
  });
  it("rejects a missing assessment sheet and formula-based actual scores", async () => {
    await expect(
      inspectHistoricalWorkbook("TEST.xlsx", await historicalWorkbook({ missingSheet: true }))
    ).rejects.toThrow("Competency Evaluation");
    await expect(
      inspectHistoricalWorkbook("TEST.xlsx", await historicalWorkbook({ formulaScore: true }))
    ).rejects.toThrow("Formula");
  });
  it("rejects unpersistable qualification provenance at inspection", async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await historicalWorkbook()) as unknown as ExcelJS.Buffer);
    book.getWorksheet("Level Expectations")!.getCell("D36").value = "x".repeat(201);
    await expect(
      inspectHistoricalWorkbook("TEST.xlsx", Buffer.from(await book.xlsx.writeBuffer()))
    ).rejects.toThrow("200 characters");
  });
  it("rejects invalid archives and unsafe filenames without exposing parser internals", async () => {
    await expect(inspectHistoricalWorkbook("TEST.xlsx", Buffer.from("not xlsx"))).rejects.toThrow(
      "valid Excel"
    );
    await expect(
      inspectHistoricalWorkbook("../../TEST.xlsx", await historicalWorkbook())
    ).rejects.toThrow("filename");
  });
  it.each(["richText", "hyperlink"] as const)(
    "applies the cell text limit to %s values",
    async (kind) => {
      const book = new ExcelJS.Workbook();
      await book.xlsx.load((await historicalWorkbook()) as unknown as ExcelJS.Buffer);
      const content = "x".repeat(16001);
      book.getWorksheet("Competency Evaluation")!.getCell("F3").value =
        kind === "richText"
          ? { richText: [{ text: content }] }
          : { text: content, hyperlink: "https://example.invalid/evidence" };
      await expect(
        inspectHistoricalWorkbook("TEST.xlsx", Buffer.from(await book.xlsx.writeBuffer()))
      ).rejects.toThrow("16,000");
    }
  );
  it("bounds the total expanded assessment text even when cells reuse shared strings", async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Competency Evaluation");
    sheet.addRow(["Area", "ID", "Title"]);
    sheet.addRow([]);
    for (let index = 0; index < 150; index++)
      sheet.addRow(["Synthetic", `C${index}`, "Criterion", null, 0, "x".repeat(16000), 1, ""]);
    await expect(
      inspectHistoricalWorkbook("TEST.xlsx", Buffer.from(await book.xlsx.writeBuffer()))
    ).rejects.toThrow("assessment text");
  });
  it("rejects out-of-bounds merged ranges before constructing the ExcelJS workbook", async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Competency Evaluation");
    sheet.mergeCells("A1:A2001");
    const content = Buffer.from(await book.xlsx.writeBuffer());
    const loader = vi.spyOn(Object.getPrototypeOf(book.xlsx) as typeof book.xlsx, "load");
    try {
      await expect(inspectHistoricalWorkbook("TEST.xlsx", content)).rejects.toThrow("supported");
      expect(loader).not.toHaveBeenCalled();
    } finally {
      loader.mockRestore();
    }
  });
  it("bounds named ranges before the consumer can expand them", async () => {
    const bytes = await editedArchive((entries) => {
      const xml = entries.get("xl/workbook.xml")!;
      entries.set(
        "xl/workbook.xml",
        xml.replace(
          "</workbook>",
          "<definedNames><definedName name=\"OldRange\">'Competency Evaluation'!$A$1:$A$2001</definedName></definedNames></workbook>"
        )
      );
    });
    await rejectsBeforeLoad(bytes);
  });
  it.each([
    ["columns", '<cols><col min="1" max="65" width="12"/></cols>'],
    [
      "validations",
      '<dataValidations><dataValidation type="whole" sqref="A1:A2001"><formula1>0</formula1></dataValidation></dataValidations>',
    ],
  ])(
    "ignores unused %s without expanding their metadata or changing observations",
    async (_label, metadata) => {
      const bytes = await editedArchive((entries) =>
        entries.set(
          "xl/worksheets/sheet1.xml",
          entries
            .get("xl/worksheets/sheet1.xml")!
            .replace("</worksheet>", `${metadata}</worksheet>`)
        )
      );
      const book = new ExcelJS.Workbook();
      const loader = vi.spyOn(Object.getPrototypeOf(book.xlsx) as typeof book.xlsx, "load");
      try {
        const result = await inspectHistoricalWorkbook("TEST.xlsx", bytes);
        expect(result.rows).toHaveLength(2);
        expect(result.rows[0]).toMatchObject({
          code: "EF01",
          selfScore: "0",
          assessorScore: "2",
          evidence: "Original evidence",
        });
        expect(loader).toHaveBeenCalledTimes(1);
        expect(loader.mock.calls[0]?.[1]?.ignoreNodes).toEqual(
          expect.arrayContaining(["cols", "dataValidations"])
        );
        const loaded = await loader.mock.results[0]!.value;
        expect(loaded.getWorksheet("Competency Evaluation")!.columns.length).toBeLessThanOrEqual(
          64
        );
        expect(
          loaded.getWorksheet("Competency Evaluation")!.getCell("A1").dataValidation
        ).toBeUndefined();
      } finally {
        loader.mockRestore();
      }
    }
  );
  it.each([
    ["xl/nested/xl/worksheets/sheet1.xml", true],
    ["xl/nested/xl/worksheets/sheet1.xml", false],
    ["xl/worksheets/sheet1.xml.bak", false],
    ["./xl/worksheets/sheet1.xml", false],
    ["xl/./worksheets/sheet1.xml", false],
    ["xl//worksheets/sheet1.xml", false],
  ] as const)(
    "rejects noncanonical consumer worksheet %s referenced=%s before load",
    async (path, referenced) => {
      const bytes = await editedArchive((entries) => {
        const xml = entries.get("xl/worksheets/sheet1.xml")!;
        entries.set(
          path,
          xml.replace(
            "</worksheet>",
            '<mergeCells><mergeCell ref="A1:A2001"/></mergeCells></worksheet>'
          )
        );
        if (referenced) {
          entries.delete("xl/worksheets/sheet1.xml");
          const rels = entries.get("xl/_rels/workbook.xml.rels")!;
          const updated = rels.replace(
            new RegExp('Target="[^"]*worksheets/sheet1[.]xml"'),
            'Target="nested/xl/worksheets/sheet1.xml"'
          );
          expect(updated).not.toBe(rels);
          entries.set("xl/_rels/workbook.xml.rels", updated);
        }
      });
      await rejectsBeforeLoad(bytes);
    }
  );
  it("bounds sparse worksheet IDs before workbook construction", async () => {
    const bytes = await editedArchive((entries) => {
      const xml = entries.get("xl/workbook.xml")!;
      expect(xml).toContain('sheetId="1"');
      entries.set("xl/workbook.xml", xml.replace('sheetId="1"', 'sheetId="50001"'));
    });
    await rejectsBeforeLoad(bytes);
  });
  it("budgets repeated individually bounded named ranges together", async () => {
    const bytes = await editedArchive((entries) => {
      const metadata = Array.from(
        { length: 26 },
        (_, index) =>
          `<definedName name="N${index}">'Competency Evaluation'!$A$1:$A$2000</definedName>`
      ).join("");
      entries.set(
        "xl/workbook.xml",
        entries
          .get("xl/workbook.xml")!
          .replace("</workbook>", `<definedNames>${metadata}</definedNames></workbook>`)
      );
    });
    await rejectsBeforeLoad(bytes);
  });
  it("budgets sparse named-matrix row and column indexes, not only referenced cells", async () => {
    const bytes = await editedArchive((entries) => {
      const metadata = Array.from(
        { length: 51 },
        (_, index) =>
          `<definedName name="Sparse${index}">'Competency Evaluation'!$A$1000</definedName>`
      ).join("");
      entries.set(
        "xl/workbook.xml",
        entries
          .get("xl/workbook.xml")!
          .replace("</workbook>", `<definedNames>${metadata}</definedNames></workbook>`)
      );
    });
    await rejectsBeforeLoad(bytes);
  });
  it.each(["inspection", "expectations"] as const)(
    "preserves %s with small metadata ranges, union names and broken legacy names",
    async (kind) => {
      const bytes = await editedArchive((entries) => {
        const metadata =
          '<cols><col min="1" max="8" width="12"/></cols><dataValidations><dataValidation sqref="F3 F4 G3:G4"/></dataValidations>';
        entries.set(
          "xl/worksheets/sheet1.xml",
          entries
            .get("xl/worksheets/sheet1.xml")!
            .replace("</worksheet>", `${metadata}</worksheet>`)
        );
        const names =
          "<definedNames><definedName name=\"Bounded\">'Competency Evaluation'!$A$1:$B$4,'Level Expectations'!$C$2:$D$4</definedName><definedName name=\"Legacy\">#REF!</definedName></definedNames>";
        entries.set(
          "xl/workbook.xml",
          entries.get("xl/workbook.xml")!.replace("</workbook>", `${names}</workbook>`)
        );
      });
      if (kind === "inspection") {
        const result = await inspectHistoricalWorkbook("TEST.xlsx", bytes);
        expect(result.rows).toEqual(
          (await inspectHistoricalWorkbook("TEST.xlsx", await historicalWorkbook())).rows
        );
        expect(result.suggestedQualification).toBe("SwSER");
      } else {
        expect(await readHistoricalExpectations(bytes)).toEqual(
          await readHistoricalExpectations(await historicalWorkbook())
        );
      }
    }
  );
  describe.each(["inspection", "expectations"] as const)(
    "inherited workbook dictionary keys through %s",
    (kind) => {
      it.each([
        ["SyntheticProbe", "__proto__!$A$777"],
        ["SyntheticProbe", "'__proto__'!$A$777"],
        ["SyntheticProbe", "constructor!$A$777"],
        ["SyntheticProbe", "'constructor'!$A$777"],
        ["SyntheticProbe", "toString!$A$777"],
        ["SyntheticProbe", "'toString'!$A$777"],
        ["SyntheticProbe", "hasOwnProperty!$A$777"],
        ["SyntheticProbe", "&#95;&#95;proto&#95;&#95;!$A$777"],
        ["SyntheticProbe", "__proto__<![CDATA[x]]>!$A$777"],
        ["SyntheticProbe", "'__proto__<![CDATA[x]]>'!$A$777"],
        ["SyntheticProbe", "constructor<![CDATA[x]]>!$A$777"],
        ["SyntheticProbe", "'constructor<![CDATA[x]]>'!$A$777"],
        ["SyntheticProbe", "toString<![CDATA[x]]>!$A$777"],
        ["SyntheticProbe", "'toString<![CDATA[x]]>'!$A$777"],
        ["__proto__", "'Competency Evaluation'!$A$1"],
        ["constructor", "'Competency Evaluation'!$A$1"],
        ["toString", "#REF!"],
      ])(
        "rejects name %s and reference %s before load without changing built-ins",
        async (name, reference) => {
          const bytes = await editedArchive((entries) =>
            entries.set(
              "xl/workbook.xml",
              entries
                .get("xl/workbook.xml")!
                .replace(
                  "</workbook>",
                  `<definedNames><definedName name="${name}">${reference}</definedName></definedNames></workbook>`
                )
            )
          );
          const targets = [
            ...new Set<object>([
              Object.prototype,
              Object,
              ...Object.values(Object.getOwnPropertyDescriptors(Object.prototype)).flatMap(
                (descriptor) =>
                  typeof descriptor.value === "function" ? [descriptor.value as object] : []
              ),
            ]),
          ];
          const before = targets.map((target) => Object.getOwnPropertyDescriptor(target, "777"));
          const book = new ExcelJS.Workbook();
          const loader = vi.spyOn(Object.getPrototypeOf(book.xlsx) as typeof book.xlsx, "load");
          try {
            const result =
              kind === "inspection"
                ? inspectHistoricalWorkbook("TEST.xlsx", bytes)
                : readHistoricalExpectations(bytes);
            await expect(result).rejects.toThrow("supported");
            expect(loader).not.toHaveBeenCalled();
            expect(targets.map((target) => Object.getOwnPropertyDescriptor(target, "777"))).toEqual(
              before
            );
          } finally {
            loader.mockRestore();
            targets.forEach((target, index) => {
              const descriptor = before[index];
              if (descriptor) Object.defineProperty(target, "777", descriptor);
              else Reflect.deleteProperty(target, "777");
            });
          }
        }
      );
    }
  );
  describe.each(["inspection", "expectations"] as const)("CDATA metadata through %s", (kind) => {
    it.each([
      [
        "sparse addresses",
        Array.from(
          { length: 51 },
          (_, index) =>
            `<definedName name="Sparse${index}">'Competency Evaluation'!$A$<![CDATA[x]]>1000</definedName>`
        ).join(""),
      ],
      [
        "otherwise harmless references",
        "<definedName name=\"Bounded\">'Competency Evaluation'!$A$1<![CDATA[]]></definedName>",
      ],
    ])("rejects %s before the consumer can discard CDATA", async (_label, metadata) => {
      const bytes = await editedArchive((entries) =>
        entries.set(
          "xl/workbook.xml",
          entries
            .get("xl/workbook.xml")!
            .replace("</workbook>", `<definedNames>${metadata}</definedNames></workbook>`)
        )
      );
      const book = new ExcelJS.Workbook();
      const loader = vi.spyOn(Object.getPrototypeOf(book.xlsx) as typeof book.xlsx, "load");
      try {
        const result =
          kind === "inspection"
            ? inspectHistoricalWorkbook("TEST.xlsx", bytes)
            : readHistoricalExpectations(bytes);
        await expect(result).rejects.toThrow("supported");
        expect(loader).not.toHaveBeenCalled();
      } finally {
        loader.mockRestore();
      }
    });
  });
});
