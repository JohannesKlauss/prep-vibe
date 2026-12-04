import type { ESTree } from "vite-plus/lint/plugins";

import {
	builtInTypeName,
	emptyDictionaryResolution,
	isGenericAlias,
	dictionarySubstitution,
	resolveDictionaryAlias,
	TRANSPARENT_WRAPPERS,
	typeReferenceName,
	unwrapTransparentType,
	type DictionaryTypeResolution,
	type TypeEnvironment,
} from "./dictionary-types.ts";
import { hasBroadRecordKey, isBroadMappedKey } from "./dictionary-keys.ts";

type WideningTargetKind =
	| "anonymous object"
	| "generic container"
	| "object"
	| "open dictionary"
	| "unknown";

export type WideningTarget = {
	readonly kind: WideningTargetKind;
};

const keywordTargets: ReadonlyMap<string, WideningTargetKind> = new Map([
	["TSUnknownKeyword", "unknown"],
	["TSObjectKeyword", "object"],
]);

function objectLiteralTarget(
	type: ESTree.TSTypeLiteral,
	insideAlias: boolean,
): WideningTargetKind | null {
	if (type.members.some((member) => member.type === "TSIndexSignature")) {
		return "open dictionary";
	}
	return !insideAlias && type.members.length > 0 ? "anonymous object" : null;
}

function mappedTypeTarget(
	type: ESTree.TSMappedType,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): WideningTargetKind | null {
	if (resolution.resolvingAliases.size === 0) return "open dictionary";
	return isBroadMappedKey(type.constraint, environment, resolution.substitutions)
		? "open dictionary"
		: null;
}

function builtInTarget(
	name: string | null,
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): WideningTargetKind | null | undefined {
	if (name === "Record") {
		return hasBroadRecordKey(reference, environment, resolution.substitutions)
			? "open dictionary"
			: null;
	}
	if (name === null || !TRANSPARENT_WRAPPERS.has(name)) return undefined;
	const wrapped = reference.typeArguments?.params[0];
	return wrapped === undefined ? null : wideningTarget(wrapped, environment, resolution);
}

function isOuterGenericAlias(
	resolution: DictionaryTypeResolution,
	alias: ESTree.TSTypeAliasDeclaration,
): boolean {
	return resolution.resolvingAliases.size === 0 && isGenericAlias(alias);
}

function aliasTarget(
	name: string,
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): WideningTargetKind | null {
	const resolved = resolveDictionaryAlias(name, reference, environment, resolution);
	if (resolved === null) return null;
	const target = wideningTarget(resolved.alias.typeAnnotation, environment, resolved);
	if (!isOuterGenericAlias(resolution, resolved.alias)) return target;
	return target === "open dictionary" ? "generic container" : null;
}

function referenceTarget(
	reference: ESTree.TSTypeReference,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): WideningTargetKind | null {
	const name = typeReferenceName(reference);
	if (name === null) return null;
	const substitution = dictionarySubstitution(name, resolution.substitutions);
	if (substitution !== undefined) {
		return substitution === null
			? null
			: wideningTarget(substitution, environment, resolution);
	}
	const target = builtInTarget(builtInTypeName(name, reference, environment), reference, environment, resolution);
	return target === undefined ? aliasTarget(name, reference, environment, resolution) : target;
}

function wideningTarget(
	type: ESTree.TSType,
	environment: TypeEnvironment,
	resolution: DictionaryTypeResolution,
): WideningTargetKind | null {
	const unwrapped = unwrapTransparentType(type);
	switch (unwrapped.type) {
		case "TSTypeLiteral":
			return objectLiteralTarget(unwrapped, resolution.resolvingAliases.size > 0);
		case "TSMappedType":
			return mappedTypeTarget(unwrapped, environment, resolution);
		case "TSTypeReference":
			return referenceTarget(unwrapped, environment, resolution);
		default:
			return keywordTargets.get(unwrapped.type) ?? null;
	}
}

export function classifyWideningTarget(
	type: ESTree.TSType,
	environment: TypeEnvironment,
): WideningTarget | null {
	const kind = wideningTarget(type, environment, emptyDictionaryResolution());
	return kind === null ? null : { kind };
}
