import type { ESTree } from "vite-plus/lint/plugins";

import {
	isBuiltIn,
	isGenericAlias,
	dictionarySubstitution,
	typeReferenceName,
	unwrapTransparentType,
	type TypeEnvironment,
	type TypeSubstitutions,
} from "./dictionary-types.ts";
import { visibleTypeAlias } from "./type-alias-resolution.ts";

const broadKeyPrimitives = new Set(["TSStringKeyword", "TSNumberKeyword", "TSSymbolKeyword"]);

export function hasBroadRecordKey(
	type: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	substitutions: TypeSubstitutions,
): boolean {
	const key = type.typeArguments?.params[0];
	return key === undefined || isBroadMappedKey(key, environment, substitutions);
}

export function isBroadMappedKey(
	type: ESTree.TSType,
	environment: TypeEnvironment,
	substitutions: TypeSubstitutions,
	visitedAliases: ReadonlySet<string> = new Set(),
): boolean {
	const unwrapped = unwrapTransparentType(type);
	if (broadKeyPrimitives.has(unwrapped.type)) return true;
	if (unwrapped.type === "TSUnionType") {
		return unwrapped.types.some((member) =>
			isBroadMappedKey(member, environment, substitutions, visitedAliases),
		);
	}
	if (unwrapped.type !== "TSTypeReference") return false;
	const name = typeReferenceName(unwrapped);
	if (name === null) return false;
	const substitution = dictionarySubstitution(name, substitutions);
	if (substitution != null) {
		return isBroadMappedKey(substitution, environment, substitutions, visitedAliases);
	}
	if (name === "PropertyKey" && isBuiltIn(name, unwrapped, environment)) return true;
	const alias = visibleTypeAlias(name, unwrapped, environment.typeAliases);
	if (
		alias === null ||
		isGenericAlias(alias) ||
		visitedAliases.has(name)
	) {
		return false;
	}
	const nextVisited = new Set(visitedAliases);
	nextVisited.add(name);
	return isBroadMappedKey(alias.typeAnnotation, environment, substitutions, nextVisited);
}
