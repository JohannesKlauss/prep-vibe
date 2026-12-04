import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree, SourceCode } from "vite-plus/lint/plugins";

import {
  arrayMethodTarget,
  isKnownArrayExpression,
  resolveArrayBinding,
  unwrapArrayExpression,
} from "../shared/array-method.ts";
import { enclosingAccumulator, type ReducerAccumulator } from "../shared/reducer-callback.ts";

const arrayCopyMethods = new Set(["concat", "slice", "toSpliced", "toSorted", "toReversed", "with"]);

function isGlobalCopyOwner(sourceCode: SourceCode, node: ESTree.Node, name: string): boolean {
  node = unwrapArrayExpression(node);
  if (node.type !== "Identifier" || node.name !== name) return false;
  const variable = resolveArrayBinding(sourceCode, node);
  return variable === null || variable.defs.length === 0;
}

function assignsAccumulator(
  sourceCode: SourceCode,
  node: ESTree.CallExpression,
  owner: ESTree.Node,
  isAccumulator: (expression: ESTree.Node) => boolean,
): boolean {
  if (!isGlobalCopyOwner(sourceCode, owner, "Object")) return false;
  const target = node.arguments[0];
  if (target === undefined || unwrapArrayExpression(target).type !== "ObjectExpression") return false;
  return node.arguments.slice(1).some(isAccumulator);
}

function arrayFromAccumulator(
  sourceCode: SourceCode,
  node: ESTree.CallExpression,
  owner: ESTree.Node,
  isAccumulator: (expression: ESTree.Node) => boolean,
): boolean {
  const [source] = node.arguments;
  return isGlobalCopyOwner(sourceCode, owner, "Array") &&
    source !== undefined && isAccumulator(source);
}

function copiesArrayAccumulator(
  sourceCode: SourceCode,
  object: ESTree.Node,
  initialValue: ESTree.Node | undefined,
  isAccumulator: (expression: ESTree.Node) => boolean,
): boolean {
  return initialValue !== undefined &&
    isKnownArrayExpression(sourceCode, initialValue) &&
    isAccumulator(object);
}

function copiesAccumulator(
  sourceCode: SourceCode,
  node: ESTree.CallExpression,
  method: NonNullable<ReturnType<typeof arrayMethodTarget>>,
  accumulator: ReducerAccumulator,
): boolean {

  if (method.name === "assign") return assignsAccumulator(sourceCode, node, method.object, accumulator.contains);
  if (method.name === "from") return arrayFromAccumulator(sourceCode, node, method.object, accumulator.contains);
  return arrayCopyMethods.has(method.name) &&
    copiesArrayAccumulator(sourceCode, method.object, accumulator.initialValue, accumulator.contains);
}

/** Reject non-spread copies of reducer accumulators; pair with oxc/no-accumulating-spread. */
export const noReduceAccumulatorCopyRule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow copying growing reducer accumulators with Object.assign, Array.from, or array copy methods." },
    messages: {
      accumulatorCopy: "Do not copy the reducer accumulator on every iteration; growing copies can cause quadratic work. Mutate a fresh, locally owned accumulator and return it, or use an iterator pipeline/flatMap.",
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        const method = arrayMethodTarget(node.callee);
        if (method === null) return;
        const accumulator = enclosingAccumulator(context.sourceCode, node);
        if (accumulator === null) return;
        if (copiesAccumulator(context.sourceCode, node, method, accumulator)) {
          context.report({ node, messageId: "accumulatorCopy" });
        }
      },
    };
  },
});
