import { defineRule } from "vite-plus/lint/plugins";

import { resolveVariable } from "../shared/scope.ts";

import type { ESTree, SourceCode, Variable } from "vite-plus/lint/plugins";

const moduleMockMethods = new Set(["doMock", "mock", "unstable_mockModule"]);

const testFrameworkGlobals = new Set(["vi", "jest"]);
const frameworkImportNames = new Map([
  ["vitest", "vi"],
  ["vite-plus/test", "vi"],
  ["@jest/globals", "jest"],
]);

function importedName(node: ESTree.Node): string | null {
  if (node.type !== "ImportSpecifier") return null;
  return node.imported.type === "Identifier" ? node.imported.name : node.imported.value;
}

function isFrameworkImport(definition: Variable["defs"][number]): boolean {
  if (definition.type !== "ImportBinding" || definition.parent?.type !== "ImportDeclaration") {
    return false;
  }
  const frameworkName = frameworkImportNames.get(definition.parent.source.value);
  return frameworkName !== undefined && frameworkName === importedName(definition.node);
}

function isTestFrameworkObject(
  sourceCode: SourceCode,
  expression: ESTree.Expression,
): boolean {
  if (expression.type !== "Identifier") return false;
  const hasGlobalName = testFrameworkGlobals.has(expression.name);
  if (hasGlobalName && sourceCode.isGlobalReference(expression)) return true;

  const variable = resolveVariable(sourceCode, expression);
  if (variable === null || variable.defs.length === 0) return hasGlobalName;
  return variable.defs.some(isFrameworkImport);
}

function staticMethodName(callee: ESTree.MemberExpression): string | null {
  const property = callee.property;
  if (!callee.computed) return property.type === "Identifier" ? property.name : null;
  if (property.type !== "Literal") return null;
  return typeof property.value === "string" ? property.value : null;
}

function moduleMockCall(sourceCode: SourceCode, callee: ESTree.Node): boolean {
  if (callee.type !== "MemberExpression") return false;
  if (!isTestFrameworkObject(sourceCode, callee.object)) return false;
  const method = staticMethodName(callee);
  return method !== null && moduleMockMethods.has(method);
}

/** Ban test framework module mocking in favor of real dependency seams. */
export const noModuleMockingRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Vitest and Jest module mocking; tests must replace dependencies through real interfaces.",
    },
    messages: {
      moduleMock:
        "Replace module mocking with dependency injection through a real interface, service layer, or faithful test implementation.",
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        if (moduleMockCall(context.sourceCode, node.callee)) {
          context.report({ node, messageId: "moduleMock" });
        }
      },
    };
  },
});
