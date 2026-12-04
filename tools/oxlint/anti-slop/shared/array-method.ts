import { unwrapTransparentType } from "./dictionary-types.ts";
import { constIdentifierInitializer, resolveVariable, visitUnreassignedVariable } from "./scope.ts";

import type { ESTree, SourceCode, Variable } from "vite-plus/lint/plugins";

/** Unwrap syntax-only wrappers when inspecting array methods and accumulator references. */
export function unwrapArrayExpression(node: ESTree.Node): ESTree.Node {
  while (true) {
    switch (node.type) {
      case "ParenthesizedExpression":
      case "ChainExpression":
      case "TSAsExpression":
      case "TSTypeAssertion":
      case "TSNonNullExpression":
      case "TSSatisfiesExpression":
        node = node.expression;
        break;
      default:
        return node;
    }
  }
}

/** Resolve a local binding by scope, not by identifier spelling. */
export function resolveArrayBinding(sourceCode: SourceCode, node: ESTree.Node): Variable | null {
  node = unwrapArrayExpression(node);
  if (node.type !== "Identifier") return null;
  return resolveVariable(sourceCode, node);
}

/** Read static method names, including computed string literals, without evaluating expressions. */
export function arrayMethodTarget(
  node: ESTree.Node,
): { readonly name: string; readonly object: ESTree.Node } | null {
  node = unwrapArrayExpression(node);
  if (node.type !== "MemberExpression") return null;
  const property = node.property;
  const name = node.computed
    ? property.type === "Literal" ? property.value : null
    : property.type === "Identifier" ? property.name : null;
  return typeof name === "string" ? { name, object: node.object } : null;
}

const arrayTypeNames = new Set(["Array", "ReadonlyArray"]);
const arrayReturningMethods = new Set([
  "map", "filter", "flatMap", "slice", "concat", "toSorted", "toReversed", "toSpliced",
]);

function isArrayAnnotation(type: ESTree.TSType): boolean {
  const unwrapped = unwrapTransparentType(type);
  if (unwrapped.type === "TSArrayType" || unwrapped.type === "TSTupleType") return true;
  if (unwrapped.type !== "TSTypeReference") return false;
  return unwrapped.typeName.type === "Identifier" && arrayTypeNames.has(unwrapped.typeName.name);
}

function hasArrayBinding(
  sourceCode: SourceCode,
  node: ESTree.Node & { readonly name: string },
  visited: Set<Variable>,
): boolean {
  const variable = resolveVariable(sourceCode, node);
  if (!visitUnreassignedVariable(variable, visited)) return false;
  for (const identifier of variable.identifiers) {
    const annotation = identifier.typeAnnotation?.typeAnnotation;
    if (annotation !== undefined) return isArrayAnnotation(annotation);
  }
  const initializer = constIdentifierInitializer(variable);
  return initializer !== null && isKnownArrayExpression(sourceCode, initializer, visited);
}

/** Recognize local array evidence; unknown receivers and iterator pipelines are deliberately excluded. */
export function isKnownArrayExpression(
  sourceCode: SourceCode,
  node: ESTree.Node,
  visited = new Set<Variable>(),
): boolean {
  node = unwrapArrayExpression(node);
  if (node.type === "ArrayExpression") return true;
  if (node.type === "Identifier") return hasArrayBinding(sourceCode, node, visited);
  if (node.type !== "CallExpression") return false;
  const method = arrayMethodTarget(node.callee);
  return (
    method !== null &&
    arrayReturningMethods.has(method.name) &&
    isKnownArrayExpression(sourceCode, method.object, visited)
  );
}
