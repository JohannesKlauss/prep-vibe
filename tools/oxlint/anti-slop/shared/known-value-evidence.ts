import type { ESTree, SourceCode, Variable } from "vite-plus/lint/plugins";

import { isKnownEvidenceExpression, unwrapExpression } from "./expression-evidence.ts";
import { localFunctionForCall } from "./local-function.ts";
import { bindingAnnotation } from "./function-parameters.ts";
import { constInitializer, isReassigned, resolveVariable, variableDeclarator } from "./scope.ts";
import type { TypeEnvironment } from "./dictionary-types.ts";
import { classifyUnsafeDictionaryValue } from "./unsafe-dictionaries.ts";

function stableInitializer(variable: Variable): ESTree.Expression | null {
	const declarator = variableDeclarator(variable);
	if (declarator === null || isReassigned(variable)) return null;
	return constInitializer(declarator);
}

function unvisitedVariable(
	sourceCode: SourceCode,
	expression: ESTree.IdentifierReference,
	visited: Set<Variable>,
): Variable | null {
	const variable = resolveVariable(sourceCode, expression);
	if (variable === null || visited.has(variable)) return null;
	visited.add(variable);
	return variable;
}

export function hasKnownEvidence(
	sourceCode: SourceCode,
	expression: ESTree.Expression,
	visited = new Set<Variable>(),
): boolean {
	if (isKnownEvidenceExpression(expression)) return true;
	const node = unwrapExpression(expression);
	if (node.type !== "Identifier") return false;
	const variable = unvisitedVariable(sourceCode, node, visited);
	const initializer = variable === null ? null : stableInitializer(variable);
	return initializer !== null && hasKnownEvidence(sourceCode, initializer, visited);
}

function hasInformativeType(type: ESTree.TSType | undefined, environment: TypeEnvironment): boolean {
	return type !== undefined && classifyUnsafeDictionaryValue(type, environment) === null;
}

function hasKnownBindingType(
	sourceCode: SourceCode,
	expression: ESTree.IdentifierReference,
	environment: TypeEnvironment,
	visited: Set<Variable>,
): boolean {
	const variable = unvisitedVariable(sourceCode, expression, visited);
	if (variable === null) return false;
	const annotation = bindingAnnotation(sourceCode, variable);
	if (annotation !== null) return hasInformativeType(annotation.typeAnnotation, environment);
	const initializer = stableInitializer(variable);
	return initializer !== null && hasKnownCallArgumentEvidence(sourceCode, initializer, environment, visited);
}

function callArgumentExpression(expression: ESTree.Expression): ESTree.Expression {
	switch (expression.type) {
		case "ParenthesizedExpression":
		case "TSNonNullExpression":
		case "TSSatisfiesExpression":
			return callArgumentExpression(expression.expression);
		default:
			return expression;
	}
}

export function hasKnownCallArgumentEvidence(
	sourceCode: SourceCode,
	expression: ESTree.Expression,
	environment: TypeEnvironment,
	visited = new Set<Variable>(),
): boolean {
	const value = callArgumentExpression(expression);
	if (value.type === "TSAsExpression" || value.type === "TSTypeAssertion") {
		return hasInformativeType(value.typeAnnotation, environment);
	}
	if (value.type === "Identifier") return hasKnownBindingType(sourceCode, value, environment, visited);
	if (value.type !== "CallExpression") return isKnownEvidenceExpression(value);
	const owner = localFunctionForCall(sourceCode, value.callee);
	return hasInformativeType(owner?.returnType?.typeAnnotation, environment);
}
