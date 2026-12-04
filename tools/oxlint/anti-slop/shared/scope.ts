import type { ESTree, Scope, SourceCode, Variable } from "vite-plus/lint/plugins";

/** Resolve an identifier to its binding by walking lexical scopes upward. */
export function resolveVariable(
	sourceCode: SourceCode,
	identifier: ESTree.Node & { readonly name: string },
): Variable | null {
	let scope: Scope | null = sourceCode.getScope(identifier);
	while (scope !== null) {
		const variable = scope.set.get(identifier.name);
		if (variable !== undefined) return variable;
		scope = scope.upper;
	}
	return null;
}

export function singleDefinition(variable: Variable): Variable["defs"][number] | undefined {
	return variable.defs.length === 1 ? variable.defs[0] : undefined;
}

export function variableDeclarator(variable: Variable): ESTree.VariableDeclarator | null {
	const definition = singleDefinition(variable);
	return definition?.type === "Variable" && definition.node.type === "VariableDeclarator"
		? definition.node
		: null;
}

export function isReassigned(variable: Variable): boolean {
  return variable.references.some(reference => reference.isWrite() && !reference.init);
}


export function constInitializer(declarator: ESTree.VariableDeclarator): ESTree.Expression | null {
	const declaration = declarator.parent;
	if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const") return null;
	return declarator.init;
}

export function constIdentifierInitializer(variable: Variable): ESTree.Expression | null {
	for (const definition of variable.defs) {
		if (definition.type !== "Variable" || definition.node.type !== "VariableDeclarator") continue;
		if (definition.node.id.type !== "Identifier") continue;
		const initializer = constInitializer(definition.node);
		if (initializer !== null) return initializer;
	}
	return null;
}


/** Record a binding while tracing immutable initializer chains so aliases cannot cycle. */
export function visitUnreassignedVariable(
	variable: Variable | null,
	visited: Set<Variable>,
): variable is Variable {
	if (variable === null || visited.has(variable)) return false;
	if (isReassigned(variable)) return false;
	visited.add(variable);
	return true;
}
