import type { ESTree, SourceCode, Variable } from "vite-plus/lint/plugins";

import { arrayMethodTarget, resolveArrayBinding, unwrapArrayExpression } from "./array-method.ts";
import { enclosingFunction, type FunctionExpression } from "./local-function.ts";
import { constIdentifierInitializer, visitUnreassignedVariable } from "./scope.ts";

const reducerMethods = new Set(["reduce", "reduceRight"]);

function callbackOwner(callback: FunctionExpression): ESTree.CallExpression | null {
  let owner: ESTree.Node | null = callback.parent;
  while (owner !== null && unwrapArrayExpression(owner) === callback) owner = owner.parent;
  return owner?.type === "CallExpression" ? owner : null;
}

function hasReducerCallback(
  call: ESTree.CallExpression,
  callback: FunctionExpression,
): boolean {
  const [firstArgument] = call.arguments;
  return firstArgument !== undefined && unwrapArrayExpression(firstArgument) === callback;
}

function reducerCall(callback: FunctionExpression): ESTree.CallExpression | null {
  const owner = callbackOwner(callback);
  if (owner === null || owner.arguments.length > 2) return null;
  if (!hasReducerCallback(owner, callback)) return null;
  const method = arrayMethodTarget(owner.callee);
  return method !== null && reducerMethods.has(method.name) ? owner : null;
}

function accumulatorParameter(callback: FunctionExpression) {
  const [parameter] = callback.params;
  const binding = parameter?.type === "AssignmentPattern" ? parameter.left : parameter;
  return binding?.type === "Identifier" ? binding : null;
}

function enclosingReducer(node: ESTree.Node) {
  const callback = enclosingFunction(node);
  if (callback === null || callback.type === "FunctionDeclaration") return null;
  const call = reducerCall(callback);
  if (call === null) return null;
  const accumulator = accumulatorParameter(callback);
  if (accumulator === null) return null;
  return { callback, accumulator, initialValue: call.arguments[1] };
}

function accumulatorVariable(
  sourceCode: SourceCode,
  reducer: NonNullable<ReturnType<typeof enclosingReducer>>,
) {
  return sourceCode.getDeclaredVariables(reducer.callback).find(variable =>
    variable.identifiers.some(identifier => identifier.start === reducer.accumulator.start),
  );
}

function referencesAccumulator(
  sourceCode: SourceCode,
  node: ESTree.Node,
  accumulator: Variable,
  visited = new Set<Variable>(),
): boolean {
  const variable = resolveArrayBinding(sourceCode, node);
  if (variable === accumulator) return true;
  if (!visitUnreassignedVariable(variable, visited)) return false;
  const initializer = constIdentifierInitializer(variable);
  return initializer !== null && referencesAccumulator(sourceCode, initializer, accumulator, visited);
}

export type ReducerAccumulator = {
  readonly initialValue: ESTree.Node | undefined;
  readonly contains: (node: ESTree.Node) => boolean;
};

export function enclosingAccumulator(sourceCode: SourceCode, node: ESTree.Node): ReducerAccumulator | null {
  const reducer = enclosingReducer(node);
  if (reducer === null) return null;
  const variable = accumulatorVariable(sourceCode, reducer);
  if (variable === undefined) return null;
  return {
    initialValue: reducer.initialValue,
    contains: (node) => referencesAccumulator(sourceCode, node, variable),
  };
}
