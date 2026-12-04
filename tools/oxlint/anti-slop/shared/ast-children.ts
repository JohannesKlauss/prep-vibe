import type { ESTree } from "vite-plus/lint/plugins";

export type VisitorKeys = Readonly<Record<string, readonly string[]>>;

function isNode(value: unknown): value is ESTree.Node {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof value.type === "string"
	);
}

function childNodes(value: unknown): readonly ESTree.Node[] {
	if (isNode(value)) return [value];
	return Array.isArray(value) ? value.filter(isNode) : [];
}

export function visitSubtree(
	node: ESTree.Node,
	visitorKeys: VisitorKeys,
	visit: (node: ESTree.Node) => void,
): void {
	visit(node);
	// SAFETY: Oxlint's visitor keys identify only ESTree child-node properties.
	const fields = node as unknown as Readonly<Record<string, unknown>>;
	for (const key of visitorKeys[node.type] ?? []) {
		for (const child of childNodes(fields[key])) {
			visitSubtree(child, visitorKeys, visit);
		}
	}
}
