import type { ESTree, SourceCode, Variable } from "vite-plus/lint/plugins";

import { unwrapExpression } from "./expression-evidence.ts";
import { resolveVariable, singleDefinition, variableDeclarator } from "./scope.ts";

export type FunctionExpression = ESTree.ArrowFunctionExpression | ESTree.Function;

const functionTypes = new Set([
	"ArrowFunctionExpression",
	"FunctionDeclaration",
	"FunctionExpression",
	"TSDeclareFunction",
	"TSEmptyBodyFunctionExpression",
]);
const runtimeFunctionTypes = new Set([
	"ArrowFunctionExpression",
	"FunctionDeclaration",
	"FunctionExpression",
]);

export function isFunctionExpression(node: ESTree.Node): node is FunctionExpression {
	return functionTypes.has(node.type);
}

function isRuntimeFunction(node: ESTree.Node): node is FunctionExpression {
	return runtimeFunctionTypes.has(node.type);
}

function functionFromBinding(variable: Variable): FunctionExpression | null {
	const definition = singleDefinition(variable);
	if (definition?.type === "FunctionName" && isFunctionExpression(definition.node)) {
		return definition.node;
	}
	const initializer = variableDeclarator(variable)?.init;
	if (initializer == null) return null;
	const expression = unwrapExpression(initializer);
	return isFunctionExpression(expression) ? expression : null;
}

export function localFunctionForCall(
	sourceCode: SourceCode,
	callee: ESTree.Expression,
): FunctionExpression | null {
	const unwrapped = unwrapExpression(callee);
	if (isFunctionExpression(unwrapped)) return unwrapped;
	if (unwrapped.type !== "Identifier") return null;
	const variable = resolveVariable(sourceCode, unwrapped);
	return variable === null ? null : functionFromBinding(variable);
}

export function enclosingFunction(node: ESTree.Node): FunctionExpression | null {
	let current: ESTree.Node | null = node.parent;
	while (current !== null && current.type !== "Program") {
		if (isRuntimeFunction(current)) return current;
		current = current.parent;
	}
	return null;
}

export function sourceKeyName(sourceCode: SourceCode, key: ESTree.PropertyKey): string {
	if (key.type === "Identifier" || key.type === "PrivateIdentifier") return key.name;
	if (key.type === "Literal") return String(key.value);
	return sourceCode.getText(key);
}

export function functionName(sourceCode: SourceCode, owner: FunctionExpression | null): string {
	if (owner === null) return "anonymous function";
	if (owner.id !== null) return owner.id.name;
	const parent = owner.parent;
	if (parent.type === "VariableDeclarator" && parent.id.type === "Identifier")
		return parent.id.name;
	if (parent.type === "MethodDefinition") return sourceKeyName(sourceCode, parent.key);
	return "anonymous function";
}
