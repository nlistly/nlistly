import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const mainPath = join(process.cwd(), "src/main.ts");
const source = ts.createSourceFile(
  mainPath,
  readFileSync(mainPath, "utf8"),
  ts.ScriptTarget.Latest,
  true
);

function componentReference(node: ts.Node): ts.Expression | undefined {
  if (
    ts.isPropertyAssignment(node) &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
    node.name.text === "component"
  )
    return node.initializer;
  if (ts.isShorthandPropertyAssignment(node) && node.name.text === "component") return node.name;
}

it.each([
  ["component: LocalComponent", "LocalComponent"],
  ["'component': LocalComponent", "LocalComponent"],
  ["component", "component"],
])("checks the component reference in %s", (property, expected) => {
  const fixture = ts.createSourceFile(
    "route.ts",
    `const route = { path: '/example', ${property} };`,
    ts.ScriptTarget.Latest,
    true
  );
  const references: string[] = [];
  function visit(node: ts.Node) {
    const reference = componentReference(node);
    if (reference) references.push(reference.getText(fixture));
    ts.forEachChild(node, visit);
  }
  visit(fixture);
  expect(references).toEqual([expected]);
});

it("loads route components with static imports rather than dynamic imports", () => {
  const dynamicImports: string[] = [];
  const staticComponents = new Map<string, string>();
  const routeComponents: ts.Expression[] = [];
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      statement.importClause?.name &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      staticComponents.set(statement.importClause.name.text, statement.moduleSpecifier.text);
    }
  }
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      dynamicImports.push(node.getText(source));
    const reference = componentReference(node);
    if (reference) routeComponents.push(reference);
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(dynamicImports).toEqual([]);
  expect(routeComponents.length).toBeGreaterThan(0);
  for (const component of routeComponents) {
    expect(ts.isIdentifier(component), component.getText(source)).toBe(true);
    const specifier = staticComponents.get(component.getText(source));
    expect(specifier, component.getText(source)).toMatch(/\.vue$/);
    const path = specifier!.startsWith("@/")
      ? resolve(process.cwd(), "src", specifier!.slice(2))
      : resolve(dirname(mainPath), specifier!);
    expect(existsSync(path), path).toBe(true);
  }
});
