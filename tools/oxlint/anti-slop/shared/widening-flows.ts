import type { ESTree, SourceCode, Visitor } from "vite-plus/lint/plugins";

import { enclosingFunction, functionName, sourceKeyName } from "./local-function.ts";
import { resolveVariable, variableDeclarator } from "./scope.ts";

export type ReportFlow = (
	expression: ESTree.Expression,
	annotation: ESTree.TSTypeAnnotation | ESTree.TSType | null | undefined,
	subject: string,
) => void;

function assignedBinding(
	sourceCode: SourceCode,
	node: ESTree.AssignmentExpression,
): ESTree.BindingIdentifier | null {
	if (node.operator !== "=" || node.left.type !== "Identifier") return null;
	const variable = resolveVariable(sourceCode, node.left);
	if (variable === null) return null;
	const binding = variableDeclarator(variable)?.id;
	return binding?.type === "Identifier" ? binding : null;
}

function hasParentAssertion(node: ESTree.Node): boolean {
	return node.parent?.type === "TSAsExpression" || node.parent?.type === "TSTypeAssertion";
}

function declarationFlow(node: ESTree.VariableDeclarator, report: ReportFlow): void {
	if (node.init === null || node.id.type !== "Identifier") return;
	report(node.init, node.id.typeAnnotation, `binding \`${node.id.name}\``);
}

function assignmentFlow(node: ESTree.AssignmentExpression, sourceCode: SourceCode, report: ReportFlow): void {
	const binding = assignedBinding(sourceCode, node);
	if (binding === null) return;
	report(node.right, binding.typeAnnotation, `binding \`${binding.name}\``);
}

function returnFlow(node: ESTree.ReturnStatement, sourceCode: SourceCode, report: ReportFlow): void {
	if (node.argument === null) return;
	const owner = enclosingFunction(node);
	report(node.argument, owner?.returnType, `return value of \`${functionName(sourceCode, owner)}\``);
}

function arrowReturnFlow(node: ESTree.ArrowFunctionExpression, sourceCode: SourceCode, report: ReportFlow): void {
	if (node.body.type === "BlockStatement") return;
	report(node.body, node.returnType, `return value of \`${functionName(sourceCode, node)}\``);
}

function assertionFlow(node: ESTree.TSAsExpression | ESTree.TSTypeAssertion, report: ReportFlow): void {
	if (hasParentAssertion(node)) return;
	report(node.expression, node.typeAnnotation, "assertion");
}

export function wideningFlows(sourceCode: () => SourceCode, report: ReportFlow): Visitor {
	const checkProperty = (node: ESTree.PropertyDefinition | ESTree.AccessorProperty) => {
		if (node.value === null) return;
		report(node.value, node.typeAnnotation, `property \`${sourceKeyName(sourceCode(), node.key)}\``);
	};

	return {
		VariableDeclarator: (node) => declarationFlow(node, report),
		PropertyDefinition: checkProperty,
		AccessorProperty: checkProperty,
		AssignmentExpression: (node) => assignmentFlow(node, sourceCode(), report),
		ReturnStatement: (node) => returnFlow(node, sourceCode(), report),
		ArrowFunctionExpression: (node) => arrowReturnFlow(node, sourceCode(), report),
		TSAsExpression: (node) => assertionFlow(node, report),
		TSTypeAssertion: (node) => assertionFlow(node, report),
	};
}
