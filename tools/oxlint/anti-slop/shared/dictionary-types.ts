import type { ESTree } from "vite-plus/lint/plugins";

import {
	createTypeAliasEnvironment,
	hasVisibleTypeBinding,
	visibleTypeAlias,
	type TypeAliasEnvironment as LexicalTypeAliasEnvironment,
} from "./type-alias-resolution.ts";

const BUILT_INS = new Set([
	"Record",
	"Readonly",
	"Partial",
	"Required",
	"Pick",
	"Omit",
	"PropertyKey",
	"NonNullable",
]);
export const TRANSPARENT_WRAPPERS = new Set(["Readonly", "Partial", "Required", "NonNullable"]);

export type TypeSubstitutions = ReadonlyMap<string, ESTree.TSType>;

export type TypeEnvironment = {
	readonly interfaces: ReadonlyMap<string, readonly ESTree.TSInterfaceDeclaration[]>;
	readonly typeAliases: LexicalTypeAliasEnvironment;
};

function declaredStatement(statement: ESTree.Statement): ESTree.Node | null {
	return statement.type === "ExportNamedDeclaration" ||
		statement.type === "ExportDefaultDeclaration"
		? (statement.declaration ?? null)
		: statement;
}

export function createTypeEnvironment(
	program: ESTree.Program,
	visitorKeys: Readonly<Record<string, readonly string[]>>,
): TypeEnvironment {
	const interfaces = new Map<string, ESTree.TSInterfaceDeclaration[]>();

	for (const statement of program.body) {
		const declaration = declaredStatement(statement);
		if (declaration?.type !== "TSInterfaceDeclaration") continue;
		const declarations = interfaces.get(declaration.id.name) ?? [];
		declarations.push(declaration);
		interfaces.set(declaration.id.name, declarations);
	}

	return {
		interfaces,
		typeAliases: createTypeAliasEnvironment(program, visitorKeys),
	};
}

export function typeReferenceName(type: ESTree.TSTypeReference): string | null {
	return type.typeName.type === "Identifier" ? type.typeName.name : null;
}

export function isBuiltIn(
	name: string,
	use: ESTree.Node,
	environment: TypeEnvironment,
): boolean {
	return (
		BUILT_INS.has(name) &&
		!hasVisibleTypeBinding(name, use, environment.typeAliases)
	);
}

export function isUnappliedReferenceTo(type: ESTree.TSType, name: string): boolean {
	const unwrapped = unwrapTransparentType(type);
	return (
		unwrapped.type === "TSTypeReference" &&
		typeReferenceName(unwrapped) === name &&
		(unwrapped.typeArguments === null ||
			unwrapped.typeArguments === undefined ||
			unwrapped.typeArguments.params.length === 0)
	);
}

function isTransparentType(
	type: ESTree.TSType,
): type is ESTree.TSParenthesizedType | ESTree.TSTypeOperator {
	if (type.type === "TSParenthesizedType") return true;
	return type.type === "TSTypeOperator" && type.operator === "readonly";
}

export function unwrapTransparentType(type: ESTree.TSType): ESTree.TSType {
	while (isTransparentType(type)) type = type.typeAnnotation;
	return type;
}

function isNeverType(type: ESTree.TSType): boolean {
	return unwrapTransparentType(type).type === "TSNeverKeyword";
}

function isEffectivelyEmptyMember(member: ESTree.TSSignature): boolean {
	return (
		member.type === "TSPropertySignature" &&
		member.optional === true &&
		member.typeAnnotation !== null &&
		member.typeAnnotation !== undefined &&
		isNeverType(member.typeAnnotation.typeAnnotation)
	);
}

export function isEffectivelyEmptyTypeLiteral(type: ESTree.TSTypeLiteral): boolean {
	return type.members.length === 0 || type.members.every(isEffectivelyEmptyMember);
}

export function isEffectivelyEmptyInterface(
	declarations: readonly ESTree.TSInterfaceDeclaration[],
): boolean {
	if (declarations.length !== 1) return false;
	const [type] = declarations;
	return (
		type !== undefined &&
		type.extends.length === 0 &&
		(type.body.body.length === 0 || type.body.body.every(isEffectivelyEmptyMember))
	);
}

function resolvedSubstitutionArgument(
	type: ESTree.TSType,
	base: TypeSubstitutions,
	resolving: ReadonlySet<string> = new Set(),
): ESTree.TSType {
	const unwrapped = unwrapTransparentType(type);
	if (unwrapped.type !== "TSTypeReference") return type;
	const name = typeReferenceName(unwrapped);
	if (name === null || resolving.has(name)) return type;
	const substitution = base.get(name);
	if (substitution === undefined) return type;
	const nextResolving = new Set(resolving);
	nextResolving.add(name);
	return resolvedSubstitutionArgument(substitution, base, nextResolving);
}

export function aliasSubstitution(
	alias: ESTree.TSTypeAliasDeclaration,
	type: ESTree.TSTypeReference,
	base: TypeSubstitutions,
): TypeSubstitutions | null {
	const parameters = alias.typeParameters?.params ?? [];
	const arguments_ = type.typeArguments?.params ?? [];
	const next = new Map(base);
	for (const [index, parameter] of parameters.entries()) {
		const argument = arguments_[index] ?? parameter.default;
		if (argument === null || argument === undefined) return null;
		next.set(parameter.name.name, resolvedSubstitutionArgument(argument, next));
	}
	return next;
}

export type DictionaryTypeResolution = {
	readonly substitutions: TypeSubstitutions;
	readonly resolvingAliases: ReadonlySet<string>;
};

export function resolveDictionaryAlias(
	name: string,
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): (DictionaryTypeResolution & { readonly alias: ESTree.TSTypeAliasDeclaration }) | null {
	const alias = visibleTypeAlias(name, reference, environment.typeAliases);
	if (alias === null || resolution.resolvingAliases.has(name)) return null;
	const substitutions = aliasSubstitution(alias, reference, resolution.substitutions);
	if (substitutions === null) return null;
	return { alias, substitutions, resolvingAliases: new Set([...resolution.resolvingAliases, name]) };
}

export function emptyDictionaryResolution(): DictionaryTypeResolution {
	return { substitutions: new Map(), resolvingAliases: new Set() };
}

export function builtInTypeName(
	name: string,
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
): string | null {
	return isBuiltIn(name, reference, environment) ? name : null;
}


/** Resolve a type parameter without following a substitution back to itself. */
export function dictionarySubstitution(
	name: string,
	substitutions: TypeSubstitutions,
): ESTree.TSType | null | undefined {
	const substitution = substitutions.get(name);
	if (substitution === undefined) return undefined;
	return isUnappliedReferenceTo(substitution, name) ? null : substitution;
}

export function isGenericAlias(alias: ESTree.TSTypeAliasDeclaration): boolean {
	return (alias.typeParameters?.params.length ?? 0) > 0;
}
