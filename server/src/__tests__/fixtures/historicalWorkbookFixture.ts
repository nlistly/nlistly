import ExcelJS from "exceljs";

export async function historicalWorkbook(
  overrides: { missingSheet?: boolean; formulaScore?: boolean } = {}
) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(overrides.missingSheet ? "Other" : "Competency Evaluation");
  sheet.addRow(["Area", "Competency", "", "Self Assessment", "", "", "Assessor"]);
  sheet.addRow(["", "ID", "Title", "SwSER", "Score", "Evidence", "Score", "Notes"]);
  sheet.addRow([
    "Foundational",
    "EF01",
    "Analytic Thinking",
    { formula: "1+1", result: 2 },
    0,
    "Original evidence",
    2,
    "20240531 - TESTLEAD - Historical note",
  ]);
  sheet.addRow([
    "",
    "SE06",
    "Interface Management",
    1,
    1,
    "",
    overrides.formulaScore ? { formula: "1+1", result: 2 } : 2,
    "",
  ]);
  sheet.mergeCells("A3:A4");
  sheet.getCell("H201").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFFFF" } };
  const targets = workbook.addWorksheet("Level Expectations", { state: "hidden" });
  targets.getCell("B2").value = "ID";
  targets.getCell("C2").value = "Competency";
  targets.getCell("D2").value = "Associate\nExpectation";
  targets.getCell("L2").value = "SwSER Expectation";
  targets.getCell("B3").value = "EF01";
  targets.getCell("C3").value = "Analytic Thinking";
  targets.getCell("D3").value = 0;
  targets.getCell("L3").value = 2;
  targets.getCell("B4").value = "SE09";
  targets.getCell("C4").value = "Interface Management";
  targets.getCell("D4").value = 0;
  targets.getCell("L4").value = 1;
  targets.getCell("C36").value = "Highest SW Level Achieved";
  targets.getCell("D36").value = { formula: 'IF(TRUE,"SwSER","")', result: "SwSER" };
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
