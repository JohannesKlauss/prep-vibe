import type { ESTree } from "vite-plus/lint/plugins";

export type BroadTypeKind = "top" | "object" | "record";

function unwrapTypeParentheses(type: ESTree.TSType): ESTree.TSType {
  let current = type;
  while (current.type === "TSParenthesizedType") current = current.typeAnnotation;
  return current;
}

function typeReferenceName(type: ESTree.TSTypeReference): string | null {
  return type.typeName.type === "Identifier" ? type.typeName.name : null;
}

function isUnknownOrAnyType(type: ESTree.TSType): boolean {
  const unwrapped = unwrapTypeParentheses(type);
  return unwrapped.type === "TSUnknownKeyword" || unwrapped.type === "TSAnyKeyword";
}

const broadRecordKeys = new Set(["TSStringKeyword", "TSNumberKeyword", "TSSymbolKeyword"]);
const concreteObjectTypes = new Set([
  "TSArrayType",
  "TSConstructorType",
  "TSFunctionType",
  "TSMappedType",
  "TSObjectKeyword",
  "TSTupleType",
]);

function isBroadRecordKeyType(type: ESTree.TSType): boolean {
  const unwrapped = unwrapTypeParentheses(type);
  if (broadRecordKeys.has(unwrapped.type)) return true;
  if (unwrapped.type === "TSUnionType") return unwrapped.types.every(isBroadRecordKeyType);
  return unwrapped.type === "TSTypeReference" && typeReferenceName(unwrapped) === "PropertyKey";
}

function recordArguments(type: ESTree.TSTypeReference): readonly ESTree.TSType[] {
  if (typeReferenceName(type) !== "Record") return [];
  const parameters = type.typeArguments?.params ?? [];
  return parameters.length === 2 ? parameters : [];
}

function isBroadRecordReference(type: ESTree.TSTypeReference): boolean {
  if (typeReferenceName(type) === "Readonly") {
    const inner = type.typeArguments?.params[0];
    return inner !== undefined && isBroadRecordType(inner);
  }
  const [key, value] = recordArguments(type);
  if (key === undefined || value === undefined) return false;
  return isBroadRecordKeyType(key) && isUnknownOrAnyType(value);
}

function isBroadIndexSignature(member: ESTree.TSSignature | undefined): boolean {
  if (member?.type !== "TSIndexSignature" || member.parameters.length !== 1) return false;
  const [key] = member.parameters;
  if (key === undefined) return false;
  return isBroadRecordKeyType(key.typeAnnotation.typeAnnotation) &&
    isUnknownOrAnyType(member.typeAnnotation.typeAnnotation);
}

function isBroadRecordType(type: ESTree.TSType): boolean {
  const unwrapped = unwrapTypeParentheses(type);
  if (unwrapped.type === "TSTypeReference") return isBroadRecordReference(unwrapped);
  if (unwrapped.type !== "TSTypeLiteral" || unwrapped.members.length !== 1) return false;
  return isBroadIndexSignature(unwrapped.members[0]);
}

export function broadTypeKind(type: ESTree.TSType | undefined): BroadTypeKind | null {
  if (type === undefined) return null;
  const unwrapped = unwrapTypeParentheses(type);
  if (isUnknownOrAnyType(unwrapped)) return "top";
  if (unwrapped.type === "TSObjectKeyword") return "object";
  return isBroadRecordType(unwrapped) ? "record" : null;
}

function isDefinitelyObjectType(type: ESTree.TSType): boolean {
  const unwrapped = unwrapTypeParentheses(type);
  switch (unwrapped.type) {
    case "TSTypeLiteral":
      return unwrapped.members.length > 0;
    case "TSIntersectionType":
      return unwrapped.types.every(isDefinitelyObjectType);
    case "TSTypeOperator":
      return unwrapped.operator === "readonly" && isDefinitelyObjectType(unwrapped.typeAnnotation);
    default:
      return concreteObjectTypes.has(unwrapped.type);
  }
}

function isDefinitelyNarrowerRecordType(type: ESTree.TSType): boolean {
  const unwrapped = unwrapTypeParentheses(type);
  if (unwrapped.type === "TSTypeLiteral") {
    return unwrapped.members.some((member) => member.type !== "TSIndexSignature");
  }
  if (unwrapped.type !== "TSTypeReference") return false;
  if (typeReferenceName(unwrapped) === "Readonly") {
    const inner = unwrapped.typeArguments?.params[0];
    return inner !== undefined && isDefinitelyNarrowerRecordType(inner);
  }
  const [, value] = recordArguments(unwrapped);
  return value !== undefined && !isUnknownOrAnyType(value);
}

function normalizedTypeText(sourceText: string, type: ESTree.TSType): string {
  return sourceText.slice(type.start, type.end).replaceAll(/\s+/gu, "");
}

function typesHaveSameSyntax(
  sourceText: string,
  left: ESTree.TSType | null,
  right: ESTree.TSType,
): boolean {
  return (
    left !== null &&
    normalizedTypeText(sourceText, unwrapTypeParentheses(left)) ===
      normalizedTypeText(sourceText, unwrapTypeParentheses(right))
  );
}

export function assertionIsNarrower(
  sourceText: string,
  broadKind: BroadTypeKind,
  evidenceType: ESTree.TSType | null,
  assertedType: ESTree.TSType,
): boolean {
  if (broadTypeKind(assertedType) !== null) return false;
  if (broadKind === "top") return true;
  if (typesHaveSameSyntax(sourceText, evidenceType, assertedType)) return true;
  if (broadKind === "object") return isDefinitelyObjectType(assertedType);
  return isDefinitelyNarrowerRecordType(assertedType);
}
