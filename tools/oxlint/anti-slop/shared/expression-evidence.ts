import type { ESTree } from "vite-plus/lint/plugins";

export function unwrapExpression(expression: ESTree.Expression): ESTree.Expression {
	while (true) {
		switch (expression.type) {
			case "ParenthesizedExpression":
			case "TSAsExpression":
			case "TSTypeAssertion":
			case "TSNonNullExpression":
			case "TSSatisfiesExpression":
				expression = expression.expression;
				break;
			default:
				return expression;
		}
	}
}

const knownExpressions = new Set([
	"ObjectExpression",
	"ArrayExpression",
	"ArrowFunctionExpression",
	"ClassExpression",
	"FunctionExpression",
	"NewExpression",
	"Literal",
	"TemplateLiteral",
	"UnaryExpression",
]);

export function isKnownEvidenceExpression(expression: ESTree.Expression): boolean {
	return knownExpressions.has(unwrapExpression(expression).type);
}

export function isPopulatedObjectExpression(expression: ESTree.Expression): boolean {
	let current = expression;
	while (true) {
		switch (current.type) {
			case "ParenthesizedExpression":
			case "TSAsExpression":
			case "TSTypeAssertion":
			case "TSNonNullExpression":
				current = current.expression;
				break;
			default:
				return current.type === "ObjectExpression" && current.properties.length > 0;
		}
	}
}
