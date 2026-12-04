import { defineRule } from "vite-plus/lint/plugins";

import { classifyWideningTarget, type WideningTarget } from "../shared/widening-target.ts";
import { createTypeEnvironment, type TypeEnvironment } from "../shared/dictionary-types.ts";
import { unwrapExpression } from "../shared/expression-evidence.ts";
import { hasKnownEvidence } from "../shared/known-value-evidence.ts";
import { knownPredicateArgument } from "../shared/predicate-argument.ts";

import { wideningFlows, type ReportFlow } from "../shared/widening-flows.ts";

import type { ESTree, SourceCode } from "vite-plus/lint/plugins";

function isEmptyObjectExpression(expression: ESTree.Expression): boolean {
	const unwrapped = unwrapExpression(expression);
	return unwrapped.type === "ObjectExpression" && unwrapped.properties.length === 0;
}

function isDictionaryAccumulatorTarget(destination: WideningTarget): boolean {
	return destination.kind === "open dictionary" || destination.kind === "generic container";
}

function reportableTarget(
	sourceCode: SourceCode,
	expression: ESTree.Expression,
	annotation: ESTree.TSTypeAnnotation | ESTree.TSType,
	environment: TypeEnvironment,
): WideningTarget | null {
	const type = annotation.type === "TSTypeAnnotation" ? annotation.typeAnnotation : annotation;
	const destination = classifyWideningTarget(type, environment);
	if (destination === null) return null;
	if (isDictionaryAccumulatorTarget(destination) && isEmptyObjectExpression(expression)) return null;
	return hasKnownEvidence(sourceCode, expression) ? destination : null;
}

/** Detect sound syntactic cases where a known value is explicitly widened and loses evidence. */
export const noKnownValueWideningRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Disallow syntactically established values from flowing into explicitly broad or anonymous target types that discard useful evidence.",
		},
		messages: {
			widening:
				"The explicit {{target}} type on {{subject}} discards known type evidence. Keep inference, validate with `satisfies`, or use a named owner contract.",
		},
	},
	createOnce(context) {
		let environment: TypeEnvironment | null = null;

		const reportFlow: ReportFlow = (expression, annotation, subject) => {
			if (environment === null || annotation == null) return;
			const destination = reportableTarget(context.sourceCode, expression, annotation, environment);
			if (destination === null) return;
			context.report({
				node: expression,
				messageId: "widening",
				data: { subject, target: destination.kind },
			});
		};

		return {
			...wideningFlows(() => context.sourceCode, reportFlow),
			Program(node) {
				environment = createTypeEnvironment(node, context.sourceCode.visitorKeys);
			},
			CallExpression(node) {
				if (environment === null) return;
				const match = knownPredicateArgument(context.sourceCode, node, environment);
				if (match === null) return;
				context.report({
					node: match.argument,
					messageId: "widening",
					data: { subject: match.subject, target: "unknown" },
				});
			},
		};
	},
});
