import type { ESTree } from "vite-plus/lint/plugins";

import {
	builtInTypeName,
	dictionarySubstitution,
	resolveDictionaryAlias,
	TRANSPARENT_WRAPPERS,
	typeReferenceName,
	unwrapTransparentType,
	type DictionaryTypeResolution,
	type TypeEnvironment,
	type TypeSubstitutions,
} from "./dictionary-types.ts";

type ResolvedType = {
	readonly type: ESTree.TSType;
	readonly substitutions: TypeSubstitutions;
};

const dictionaryWrappers = new Set([...TRANSPARENT_WRAPPERS, "Pick", "Omit"]);

function resolveValues(
	type: ESTree.TSType | null | undefined,
	substitutions: TypeSubstitutions,
): readonly ResolvedType[] {
	return type == null ? [] : [{ type, substitutions }];
}

function builtInDictionaryValues(
	name: string,
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): readonly ResolvedType[] | null {
	if (name === "Record") {
		return resolveValues(reference.typeArguments?.params[1], resolution.substitutions);
	}
	if (!dictionaryWrappers.has(name)) return null;
	const wrapped = reference.typeArguments?.params[0];
	return wrapped === undefined ? [] : dictionaryValueTypes(wrapped, environment, resolution);
}

function referencedDictionaryValues(
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): readonly ResolvedType[] {
	const name = typeReferenceName(reference);
	if (name === null) return [];
	const substitution = dictionarySubstitution(name, resolution.substitutions);
	if (substitution !== undefined) {
		return substitution === null
			? []
			: dictionaryValueTypes(substitution, environment, resolution);
	}
	const builtIn = builtInTypeName(name, reference, environment);
	if (builtIn !== null) {
		const values = builtInDictionaryValues(builtIn, reference, environment, resolution);
		if (values !== null) return values;
	}
	const resolved = resolveDictionaryAlias(name, reference, environment, resolution);
	return resolved === null ? [] : dictionaryValueTypes(resolved.alias.typeAnnotation, environment, resolved);
}

export function dictionaryValueTypes(
	type: ESTree.TSType,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): readonly ResolvedType[] {
	const unwrapped = unwrapTransparentType(type);
	switch (unwrapped.type) {
		case "TSTypeLiteral":
			return unwrapped.members.flatMap((member) => member.type === "TSIndexSignature"
				? resolveValues(member.typeAnnotation?.typeAnnotation, resolution.substitutions)
				: []);
		case "TSMappedType":
			return resolveValues(unwrapped.typeAnnotation, resolution.substitutions);
		case "TSTypeReference":
			return referencedDictionaryValues(unwrapped, environment, resolution);
		default:
			return [];
	}
}
