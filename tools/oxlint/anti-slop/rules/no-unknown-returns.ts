import { defineRule } from "vite-plus/lint/plugins";

import type { ESTree } from "vite-plus/lint/plugins";

import {
  createTypeAliasEnvironment,
  resolvedTypeMatches,
  type TypeAliasEnvironment,
} from "../shared/type-alias-resolution.ts";

type FunctionWithReturnType =
  | ESTree.ArrowFunctionExpression
  | ESTree.Function
  | ESTree.TSCallSignatureDeclaration
  | ESTree.TSConstructSignatureDeclaration
  | ESTree.TSConstructorType
  | ESTree.TSFunctionType
  | ESTree.TSMethodSignature;

const promiseNames = new Set(["Promise", "PromiseLike"]);

function matchesPromiseValue(
  type: ESTree.TSTypeReference,
  matches: (child: ESTree.TSType) => boolean,
): boolean {
  if (type.typeName.type !== "Identifier" || !promiseNames.has(type.typeName.name)) return false;
  const value = type.typeArguments?.params[0];
  return value !== undefined && matches(value);
}

function matchesUnknown(
  type: ESTree.TSType,
  matches: (child: ESTree.TSType) => boolean,
): boolean {
  switch (type.type) {
    case "TSUnknownKeyword":
      return true;
    case "TSParenthesizedType":
      return matches(type.typeAnnotation);
    case "TSUnionType":
      return type.types.some(matches);
    case "TSTypeReference":
      return matchesPromiseValue(type, matches);
    default:
      return false;
  }
}

/** Ban function contracts that return unknown instead of a parsed domain type. */
export const noUnknownReturnsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow functions whose explicit return contract is unknown or Promise<unknown>.",
    },
    messages: {
      unknownReturn:
        "This function exposes `unknown` to its caller. Parse the value at its boundary and return a named domain type.",
    },
  },
  createOnce(context) {
    let environment: TypeAliasEnvironment | null = null;

    const checkReturnType = (node: FunctionWithReturnType) => {
      const annotation = node.returnType;
      if (annotation === null || annotation === undefined) return;
      if (environment === null) return;
      if (!resolvedTypeMatches(annotation.typeAnnotation, environment, matchesUnknown)) return;
      context.report({ node: annotation.typeAnnotation, messageId: "unknownReturn" });
    };

    return {
      Program(node) {
        environment = createTypeAliasEnvironment(
          node,
          context.sourceCode.visitorKeys,
        );
      },
      ArrowFunctionExpression: checkReturnType,
      FunctionDeclaration: checkReturnType,
      FunctionExpression: checkReturnType,
      TSCallSignatureDeclaration: checkReturnType,
      TSConstructSignatureDeclaration: checkReturnType,
      TSConstructorType: checkReturnType,
      TSDeclareFunction: checkReturnType,
      TSEmptyBodyFunctionExpression: checkReturnType,
      TSFunctionType: checkReturnType,
      TSMethodSignature: checkReturnType,
    };
  },
});
