import ts from "typescript";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { Component } from "vue";
import type { RouteRecordRaw, RouteRecordRedirectOption } from "vue-router";

const mainSource = readFileSync(join(process.cwd(), "src/main.ts"), "utf8");

export function appRoutes(components: Record<string, Component> = {}): RouteRecordRaw[] {
  const source = ts.createSourceFile("main.ts", mainSource, ts.ScriptTarget.Latest, true);
  let routes: ts.ArrayLiteralExpression | undefined;
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "createRouter"
    ) {
      const options = node.arguments[0];
      if (options && ts.isObjectLiteralExpression(options)) {
        const value = property(options, "routes");
        if (value && ts.isArrayLiteralExpression(value)) routes = value;
      }
    }
    ts.forEachChild(node, visit);
  }
  function property(object: ts.ObjectLiteralExpression, name: string) {
    return object.properties.find(
      (p): p is ts.PropertyAssignment =>
        ts.isPropertyAssignment(p) && p.name.getText(source) === name
    )?.initializer;
  }
  function literal(node: ts.Expression | undefined): string | boolean {
    if (node && ts.isStringLiteral(node)) return node.text;
    if (node?.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node?.kind === ts.SyntaxKind.FalseKeyword) return false;
    throw new Error(`Unsupported inline route literal: ${node?.getText(source)}`);
  }
  function records(array: ts.ArrayLiteralExpression, parent = ""): RouteRecordRaw[] {
    return array.elements.map((node) => {
      if (!ts.isObjectLiteralExpression(node)) throw new Error("Expected an inline route object");
      const path = literal(property(node, "path"));
      if (typeof path !== "string") throw new Error("Expected a route path");
      const fullPath = path.startsWith("/") ? path : `${parent}/${path}`;
      const redirect = property(node, "redirect");
      const metaNode = property(node, "meta");
      const meta: Record<string, string | boolean> = {};
      if (metaNode && ts.isObjectLiteralExpression(metaNode)) {
        for (const item of metaNode.properties) {
          if (!ts.isPropertyAssignment(item)) throw new Error("Expected inline route metadata");
          meta[item.name.getText(source)] = literal(item.initializer);
        }
      }
      if (redirect) {
        if (ts.isArrowFunction(redirect)) {
          // Execute only this source-declared route expression, not app startup.
          const expression = ts.transpileModule(`(${redirect.getText(source)})`, {
            compilerOptions: { target: ts.ScriptTarget.ESNext },
          }).outputText;
          const redirectFunction = runInNewContext(
            expression,
            {},
            { timeout: 1000 }
          ) as RouteRecordRedirectOption;
          return { path, redirect: redirectFunction, meta };
        }
        return { path, redirect: String(literal(redirect)), meta };
      }
      if (!property(node, "component")) throw new Error(`Missing component for ${fullPath}`);
      const children = property(node, "children");
      return {
        path,
        meta,
        component: components[fullPath] ?? { template: "<div />" },
        ...(children && ts.isArrayLiteralExpression(children)
          ? { children: records(children, fullPath) }
          : {}),
      };
    });
  }
  visit(source);
  if (!routes) throw new Error("main.ts must declare the application's routes");
  return records(routes);
}
