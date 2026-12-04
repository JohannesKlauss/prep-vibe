import type { ESTree, SourceCode } from "vite-plus/lint/plugins";

import type { TypeEnvironment } from "./dictionary-types.ts";
import {
	containsUnknownType,
	functionParameterBindingName,
	functionParameterTypeAnnotation,
	type FunctionParameter,
} from "./function-parameters.ts";
import { hasKnownCallArgumentEvidence } from "./known-value-evidence.ts";
import { functionName, localFunctionForCall, type FunctionExpression } from "./local-function.ts";

function typePredicateSubjectIndex(
	sourceCode: SourceCode,
	owner: FunctionExpression,
): number | null {
	const predicate = owner.returnType?.typeAnnotation;
	if (predicate?.type !== "TSTypePredicate" || predicate.parameterName.type !== "Identifier") {
		return null;
	}
	const predicateParameterName = predicate.parameterName.name;
	const index = owner.params.findIndex(
		(parameter) =>
			functionParameterBindingName(parameter, sourceCode) === predicateParameterName,
	);
	return index === -1 ? null : index;
}

function predicateArgument(
	sourceCode: SourceCode,
	node: ESTree.CallExpression,
	owner: FunctionExpression,
): { readonly argument: ESTree.Expression; readonly parameter: FunctionParameter } | null {
	const parameterIndex = typePredicateSubjectIndex(sourceCode, owner);
	if (parameterIndex === null) return null;
	const argument = node.arguments[parameterIndex];
	if (argument === undefined || argument.type === "SpreadElement") return null;
	const parameter = owner.params[parameterIndex];
	const annotation = parameter === undefined ? null : functionParameterTypeAnnotation(parameter);
	if (parameter === undefined || annotation == null) return null;
	return containsUnknownType(annotation.typeAnnotation) ? { argument, parameter } : null;
}

export function knownPredicateArgument(
	sourceCode: SourceCode,
	node: ESTree.CallExpression,
	environment: TypeEnvironment,
): { readonly argument: ESTree.Expression; readonly subject: string } | null {
	const owner = localFunctionForCall(sourceCode, node.callee);
	if (owner === null) return null;
	const result = predicateArgument(sourceCode, node, owner);
	if (result === null) return null;
	const { argument, parameter } = result;
	if (!hasKnownCallArgumentEvidence(sourceCode, argument, environment)) return null;
	const binding = functionParameterBindingName(parameter, sourceCode);
	const name = functionName(sourceCode, owner);
	return { argument, subject: `argument for parameter \`${binding}\` of \`${name}\`` };
}
