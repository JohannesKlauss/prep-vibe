import type { ESTree } from "vite-plus/lint/plugins";

import { visitSubtree, type VisitorKeys } from "./ast-children.ts";
import { lexicalTypeParameterNames } from "./lexical-type-parameters.ts";

type TypeScope = ESTree.Node;

type TypeBinding = {
	readonly alias: ESTree.TSTypeAliasDeclaration | null;
	readonly name: string;
	readonly scope: TypeScope;
};

type Substitution = {
	readonly substitutions: Substitutions;
	readonly type: ESTree.TSType;
};

type Substitutions = ReadonlyMap<string, Substitution>;

export type TypeAliasEnvironment = {
	readonly aliases: readonly ESTree.TSTypeAliasDeclaration[];
	readonly bindingsByName: ReadonlyMap<string, readonly TypeBinding[]>;
	readonly visitorKeys: VisitorKeys;
};

export type ResolvedTypeMatcher = (
	type: ESTree.TSType,
	matches: (child: ESTree.TSType) => boolean,
) => boolean;

const environmentsByProgram = new WeakMap<ESTree.Program, TypeAliasEnvironment>();

const typeScopes = new Set([
	"Program",
	"BlockStatement",
	"TSModuleBlock",
	"StaticBlock",
	"SwitchStatement",
]);

function enclosingTypeScope(node: ESTree.Node): TypeScope {
	let current: ESTree.Node | null = node.parent;
	while (current !== null) {
		if (typeScopes.has(current.type)) return current;
		current = current.parent;
	}
	return node;
}

function importedTypeName(node: ESTree.Node): string | null {
	switch (node.type) {
		case "ImportSpecifier":
		case "ImportDefaultSpecifier":
		case "ImportNamespaceSpecifier":
			return node.local.name;
		default:
			return null;
	}
}

function nonAliasTypeName(node: ESTree.Node): string | null {
	switch (node.type) {
		case "TSInterfaceDeclaration":
		case "TSEnumDeclaration":
		case "ClassDeclaration":
		case "ClassExpression":
			return node.id?.name ?? null;
		default:
			return importedTypeName(node);
	}
}

function declaredTypeBinding(node: ESTree.Node): Omit<TypeBinding, "scope"> | null {
	if (node.type === "TSTypeAliasDeclaration") return { alias: node, name: node.id.name };
	const name = nonAliasTypeName(node);
	return name === null ? null : { alias: null, name };
}

function collectTypeBindings(
	program: ESTree.Program,
	visitorKeys: VisitorKeys,
): Pick<TypeAliasEnvironment, "bindingsByName" | "aliases"> {
	const bindingsByName = new Map<string, TypeBinding[]>();
	const aliases: ESTree.TSTypeAliasDeclaration[] = [];
	visitSubtree(program, visitorKeys, (node) => {
		const declared = declaredTypeBinding(node);
		if (declared === null) return;
		const bindings = bindingsByName.get(declared.name) ?? [];
		bindings.push({ ...declared, scope: enclosingTypeScope(node) });
		bindingsByName.set(declared.name, bindings);
		if (declared.alias !== null) aliases.push(declared.alias);
	});
	return { bindingsByName, aliases };
}

/** Collect every lexical type alias and competing type binding in a program. */
export function createTypeAliasEnvironment(
	program: ESTree.Program,
	visitorKeys: VisitorKeys,
): TypeAliasEnvironment {
	const cached = environmentsByProgram.get(program);
	if (cached !== undefined) return cached;
	const environment = { ...collectTypeBindings(program, visitorKeys), visitorKeys };
	environmentsByProgram.set(program, environment);
	return environment;
}

function ancestorDistance(ancestor: ESTree.Node, node: ESTree.Node): number | null {
	let current: ESTree.Node | null = node;
	let distance = 0;
	while (current !== null) {
		if (current === ancestor) return distance;
		current = current.parent;
		distance += 1;
	}
	return null;
}

function nearestTypeBindings(
	name: string,
	use: ESTree.Node,
	environment: TypeAliasEnvironment,
): readonly TypeBinding[] {
	const candidates = environment.bindingsByName.get(name) ?? [];
	let nearestDistance = Number.POSITIVE_INFINITY;
	let nearest: TypeBinding[] = [];
	for (const candidate of candidates) {
		const distance = ancestorDistance(candidate.scope, use);
		if (distance === null || distance > nearestDistance) continue;
		if (distance === nearestDistance) {
			nearest.push(candidate);
			continue;
		}
		nearestDistance = distance;
		nearest = [candidate];
	}
	return nearest;
}

/** Resolve the nearest visible alias with this name, respecting lexical shadowing. */
export function visibleTypeAlias(
	name: string,
	use: ESTree.Node,
	environment: TypeAliasEnvironment,
): ESTree.TSTypeAliasDeclaration | null {
	if (lexicalTypeParameterNames(use, environment.visitorKeys).has(name)) return null;
	const bindings = nearestTypeBindings(name, use, environment);
	return bindings.length === 1 ? (bindings[0]?.alias ?? null) : null;
}

/** Return whether a local declaration shadows a built-in type at this use. */
export function hasVisibleTypeBinding(
	name: string,
	use: ESTree.Node,
	environment: TypeAliasEnvironment,
): boolean {
	return (
		lexicalTypeParameterNames(use, environment.visitorKeys).has(name) ||
		nearestTypeBindings(name, use, environment).length > 0
	);
}

function typeReferenceName(type: ESTree.TSTypeReference): string | null {
	return type.typeName.type === "Identifier" ? type.typeName.name : null;
}

function aliasSubstitutions(
	alias: ESTree.TSTypeAliasDeclaration,
	reference: ESTree.TSTypeReference,
	base: Substitutions,
): Substitutions | null {
	const parameters = alias.typeParameters?.params ?? [];
	const arguments_ = reference.typeArguments?.params ?? [];
	const next = new Map(base);
	for (const [index, parameter] of parameters.entries()) {
		const explicitArgument = arguments_[index];
		const argument = explicitArgument ?? parameter.default;
		if (argument === null || argument === undefined) return null;
		const argumentSubstitutions = explicitArgument === undefined ? next : base;
		next.set(parameter.name.name, {
			type: argument,
			substitutions: new Map(argumentSubstitutions),
		});
	}
	return next;
}

type TypeResolution = Substitution & {
	readonly resolvingAliases: ReadonlySet<ESTree.TSTypeAliasDeclaration>;
};

function resolveTypeReference(
	current: ESTree.TSTypeReference,
	environment: TypeAliasEnvironment,
	resolution: TypeResolution,
): TypeResolution | null {
	const name = typeReferenceName(current);
	if (name === null) return null;
	const { substitutions, resolvingAliases } = resolution;
	const substitution = substitutions.get(name);
	if (substitution !== undefined && !current.typeArguments?.params.length) {
		return { ...substitution, resolvingAliases };
	}
	const alias = visibleTypeAlias(name, current, environment);
	if (alias === null || resolvingAliases.has(alias)) return null;
	const nextSubstitutions = aliasSubstitutions(alias, current, substitutions);
	if (nextSubstitutions === null) return null;
	return {
		type: alias.typeAnnotation,
		substitutions: nextSubstitutions,
		resolvingAliases: new Set([...resolvingAliases, alias]),
	};
}

/** Match a type after resolving visible aliases and substituting their type parameters. */
export function resolvedTypeMatches(
	type: ESTree.TSType,
	environment: TypeAliasEnvironment,
	matcher: ResolvedTypeMatcher,
): boolean {
	const evaluate = (resolution: TypeResolution): boolean => {
		const current = resolution.type;
		const resolved = current.type === "TSTypeReference"
			? resolveTypeReference(current, environment, resolution)
			: null;
		if (resolved !== null) return evaluate(resolved);
		return matcher(current, (child) => evaluate({ ...resolution, type: child }));
	};

	return evaluate({ type, substitutions: new Map(), resolvingAliases: new Set() });
}
