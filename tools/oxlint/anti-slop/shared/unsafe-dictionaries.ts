import type { ESTree } from "vite-plus/lint/plugins";

import {
	isBuiltIn,
	emptyDictionaryResolution,
	isEffectivelyEmptyInterface,
	isEffectivelyEmptyTypeLiteral,
	dictionarySubstitution,
	resolveDictionaryAlias,
	TRANSPARENT_WRAPPERS,
	typeReferenceName,
	unwrapTransparentType,
	type DictionaryTypeResolution,
	type TypeEnvironment,
} from "./dictionary-types.ts";
import { dictionaryValueTypes } from "./dictionary-values.ts";

type UnsafeValue = "any" | "empty-object" | "object" | "union" | "unknown";

type UnsafeDictionary = {
	readonly kind: "unsafe-dictionary";
	readonly unsafeValue: UnsafeValue;
};

function unsafeIntersectionValue(
	type: ESTree.TSIntersectionType,
	check: (member: ESTree.TSType) => UnsafeValue | null,
): UnsafeValue | null {
	const members = type.types.map(check);
	if (members.includes("any")) return "any";
	return members.every((member) => member !== null) ? (members[0] ?? null) : null;
}

function unsafeReferencedValue(
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): UnsafeValue | null {
	const name = typeReferenceName(reference);
	if (name === null) return null;
	if (TRANSPARENT_WRAPPERS.has(name) && isBuiltIn(name, reference, environment)) {
		const wrapped = reference.typeArguments?.params[0];
		return wrapped === undefined ? null : unsafeDirectValue(wrapped, environment, resolution);
	}
	const substitution = dictionarySubstitution(name, resolution.substitutions);
	if (substitution !== undefined) {
		return substitution === null
			? null
			: unsafeDirectValue(substitution, environment, resolution);
	}
	return unsafeDeclaredValue(name, reference, environment, resolution);
}

function unsafeDeclaredValue(
	name: string,
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): UnsafeValue | null {
	const declarations = environment.interfaces.get(name);
	if (declarations !== undefined) {
		return isEffectivelyEmptyInterface(declarations) ? "empty-object" : null;
	}
	const resolved = resolveDictionaryAlias(name, reference, environment, resolution);
	return resolved === null ? null : unsafeDirectValue(resolved.alias.typeAnnotation, environment, resolved);
}

const unsafeKeywords: ReadonlyMap<string, UnsafeValue> = new Map([
	["TSUnknownKeyword", "unknown"],
	["TSAnyKeyword", "any"],
	["TSObjectKeyword", "object"],
]);

function unsafeDirectValue(
	type: ESTree.TSType,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): UnsafeValue | null {
	const unwrapped = unwrapTransparentType(type);
	const check = (child: ESTree.TSType) => unsafeDirectValue(child, environment, resolution);
	switch (unwrapped.type) {
		case "TSTypeLiteral":
			return isEffectivelyEmptyTypeLiteral(unwrapped) ? "empty-object" : null;
		case "TSUnionType":
			return unwrapped.types.some((member) => check(member) !== null) ? "union" : null;
		case "TSIntersectionType":
			return unsafeIntersectionValue(unwrapped, check);
		case "TSTypeReference":
			return unsafeReferencedValue(unwrapped, environment, resolution);
		default:
			return unsafeKeywords.get(unwrapped.type) ?? null;
	}
}

export function classifyUnsafeDictionaryValue(
	valueType: ESTree.TSType,
	environment: TypeEnvironment,
): UnsafeDictionary | null {
	const unsafeValue = unsafeDirectValue(valueType, environment, emptyDictionaryResolution());
	return unsafeValue === null ? null : { kind: "unsafe-dictionary", unsafeValue };
}

export function classifyUnsafeDictionary(
	type: ESTree.TSType,
	environment: TypeEnvironment,
): UnsafeDictionary | null {
	for (const valueType of dictionaryValueTypes(type, environment, emptyDictionaryResolution())) {
		const unsafeValue = unsafeDirectValue(valueType.type, environment, {
			substitutions: valueType.substitutions,
			resolvingAliases: new Set(),
		});
		if (unsafeValue !== null) return { kind: "unsafe-dictionary", unsafeValue };
	}
	return null;
}
