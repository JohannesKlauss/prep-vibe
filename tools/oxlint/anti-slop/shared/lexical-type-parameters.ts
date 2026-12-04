import type { ESTree } from "vite-plus/lint/plugins";

import { visitSubtree, type VisitorKeys } from "./ast-children.ts";

function collectInferTypeParameterNames(
	node: ESTree.Node,
	visitorKeys: VisitorKeys,
	names: Set<string>,
): void {
	visitSubtree(node, visitorKeys, (child) => {
		if (child.type === "TSInferType") names.add(child.typeParameter.name.name);
	});
}

function addDeclaredParameters(node: ESTree.Node, names: Set<string>): void {
	if (!("typeParameters" in node)) return;
	for (const parameter of node.typeParameters?.params ?? []) {
		names.add(parameter.name.name);
	}
}

function addMappedParameter(
	node: ESTree.TSMappedType,
	descendant: ESTree.Node,
	names: Set<string>,
): void {
	if (descendant === node.nameType || descendant === node.typeAnnotation) {
		names.add(node.key.name);
	}
}

/** Collect type binders that are in scope at a node and can shadow module aliases. */
export function lexicalTypeParameterNames(
	node: ESTree.Node,
	visitorKeys: VisitorKeys,
): ReadonlySet<string> {
	const names = new Set<string>();
	let descendant: ESTree.Node = node;
	let current: ESTree.Node | null = node;
	while (current !== null && current.type !== "Program") {
		addDeclaredParameters(current, names);
		if (current.type === "TSMappedType") addMappedParameter(current, descendant, names);
		if (current.type === "TSConditionalType" && descendant === current.trueType) {
			collectInferTypeParameterNames(current.extendsType, visitorKeys, names);
		}
		descendant = current;
		current = current.parent;
	}
	return names;
}
