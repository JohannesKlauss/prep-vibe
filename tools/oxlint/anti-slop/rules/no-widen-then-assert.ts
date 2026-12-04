import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree, Variable } from "vite-plus/lint/plugins";

import { assertionIsNarrower, broadTypeKind, type BroadTypeKind } from "../shared/assertion-types.ts";
import { isReassigned } from "../shared/scope.ts";

type KnownValueEvidence = {
  readonly type: ESTree.TSType | null;
};

const functionBoundaryTypes = new Set([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
  "TSDeclareFunction",
  "TSEmptyBodyFunctionExpression",
]);

function unwrapExpressionParentheses(expression: ESTree.Expression): ESTree.Expression {
  let current = expression;
  while (current.type === "ParenthesizedExpression") current = current.expression;
  return current;
}

function assertedExpression(
  node: ESTree.TSAsExpression | ESTree.TSTypeAssertion,
): ESTree.Expression {
  return unwrapExpressionParentheses(node.expression);
}

function assertionFromExpression(
  expression: ESTree.Expression,
): ESTree.TSAsExpression | ESTree.TSTypeAssertion | null {
  const unwrapped = unwrapExpressionParentheses(expression);
  return unwrapped.type === "TSAsExpression" || unwrapped.type === "TSTypeAssertion"
    ? unwrapped
    : null;
}

function functionBoundary(node: ESTree.Node): ESTree.Node | null {
  let current = node.parent;
  while (current !== null && current.type !== "Program") {
    if (functionBoundaryTypes.has(current.type)) return current;
    current = current.parent;
  }
  return null;
}

function resolvedVariableForIdentifier(
  scopes: readonly {
    readonly references: readonly {
      readonly identifier: ESTree.Node;
      readonly resolved: Variable | null;
    }[];
  }[],
  identifier: ESTree.IdentifierReference,
): Variable | null {
  for (const scope of scopes) {
    const reference = scope.references.find(
      (candidate) =>
        candidate.identifier.start === identifier.start &&
        candidate.identifier.end === identifier.end,
    );
    if (reference !== undefined) return reference.resolved;
  }
  return null;
}

function variableDeclarator(variable: Variable): ESTree.VariableDeclarator | null {
  for (const definition of variable.defs) {
    if (definition.type === "Variable" && definition.node.type === "VariableDeclarator") {
      return definition.node;
    }
  }
  return null;
}

const knownExpressionTypes = new Set([
  "Literal",
  "TemplateLiteral",
  "ArrayExpression",
  "ArrowFunctionExpression",
  "ClassExpression",
  "FunctionExpression",
  "NewExpression",
  "ObjectExpression",
]);

function immutableDeclarator(variable: Variable): ESTree.VariableDeclarator | null {
  const declarator = variableDeclarator(variable);
  if (declarator === null || declarator.init === null) return null;
  const declaration = declarator.parent;
  if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const") return null;
  return isReassigned(variable) ? null : declarator;
}

function annotatedEvidence(
  annotation: ESTree.TSType,
  identifier: ESTree.BindingIdentifier,
  boundary: ESTree.Node | null,
): KnownValueEvidence | null {
  if (functionBoundary(identifier) !== boundary) return null;
  return broadTypeKind(annotation) === null ? { type: annotation } : null;
}

type EvidenceScope = {
  readonly scopes: Parameters<typeof resolvedVariableForIdentifier>[0];
  readonly boundary: ESTree.Node | null;
  readonly visited: Set<Variable>;
};

function initializerEvidence(variable: Variable, scope: EvidenceScope): KnownValueEvidence | null {
  const declarator = immutableDeclarator(variable);
  if (declarator === null || functionBoundary(declarator) !== scope.boundary) return null;
  if (declarator.init === null) return null;
  scope.visited.add(variable);
  return knownValueEvidence(declarator.init, scope);
}

function bindingEvidence(
  identifier: ESTree.IdentifierReference,
  scope: EvidenceScope,
): KnownValueEvidence | null {
  const variable = resolvedVariableForIdentifier(scope.scopes, identifier);
  if (variable === null || scope.visited.has(variable)) return null;

  const annotated = variable.identifiers.find((binding) => binding.typeAnnotation != null);
  const annotation = annotated?.typeAnnotation?.typeAnnotation;
  return annotated !== undefined && annotation !== undefined
    ? annotatedEvidence(annotation, annotated, scope.boundary)
    : initializerEvidence(variable, scope);
}

function knownValueEvidence(
  expression: ESTree.Expression,
  scope: EvidenceScope,
): KnownValueEvidence | null {
  const unwrapped = unwrapExpressionParentheses(expression);
  if (unwrapped.type === "TSAsExpression" || unwrapped.type === "TSTypeAssertion") {
    const annotation = unwrapped.typeAnnotation;
    return broadTypeKind(annotation) === null ? { type: annotation } : null;
  }
  if (knownExpressionTypes.has(unwrapped.type)) return { type: null };
  return unwrapped.type === "Identifier" ? bindingEvidence(unwrapped, scope) : null;
}

type WidenedBinding = {
  readonly broadKind: BroadTypeKind;
  readonly evidence: KnownValueEvidence;
  readonly declaredAt: number;
  readonly boundary: ESTree.Node | null;
};

function declaratorWidening(binding: ESTree.BindingPattern, initializer: ESTree.Expression) {
  if (binding.type !== "Identifier") return null;
  const initializerAssertion = assertionFromExpression(initializer);
  const initializerKind = broadTypeKind(initializerAssertion?.typeAnnotation);
  const broadKind = broadTypeKind(binding.typeAnnotation?.typeAnnotation) ?? initializerKind;
  if (broadKind === null) return null;
  const expression = initializerAssertion !== null && initializerKind !== null
    ? assertedExpression(initializerAssertion)
    : initializer;
  return { broadKind, expression };
}

function widenedBinding(
  variable: Variable,
  scopes: EvidenceScope["scopes"],
): WidenedBinding | null {
  const declarator = immutableDeclarator(variable);
  if (declarator === null || declarator.init === null) return null;
  const widening = declaratorWidening(declarator.id, declarator.init);
  if (widening === null) return null;
  const boundary = functionBoundary(declarator);
  const evidence = knownValueEvidence(widening.expression, { scopes, boundary, visited: new Set([variable]) });
  return evidence === null ? null : { broadKind: widening.broadKind, evidence, declaredAt: declarator.end, boundary };
}

function isLaterAssertion(node: ESTree.Node, widened: WidenedBinding): boolean {
  return node.start > widened.declaredAt && functionBoundary(node) === widened.boundary;
}

/** Detect immutable local bindings that erase a known type and are later asserted back to a narrower type. */
export const noWidenThenAssertRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow local const flows that explicitly widen a known value before asserting the widened binding to a narrower type.",
    },
    messages: {
      widenThenAssert:
        'Binding "{{name}}" discards type evidence and later recreates it with an assertion. Keep the precise type from initialization through use; parse boundary input once.',
    },
  },
  createOnce(context) {
    let scopes: Parameters<typeof resolvedVariableForIdentifier>[0] = [];

    const checkAssertion = (node: ESTree.TSAsExpression | ESTree.TSTypeAssertion) => {
      const expression = assertedExpression(node);
      if (expression.type !== "Identifier") return;

      const variable = resolvedVariableForIdentifier(scopes, expression);
      if (variable === null) return;
      const widened = widenedBinding(variable, scopes);
      if (widened === null || !isLaterAssertion(node, widened)) return;
      if (!assertionIsNarrower(
        context.sourceCode.text,
        widened.broadKind,
        widened.evidence.type,
        node.typeAnnotation,
      )) return;

      context.report({
        node,
        messageId: "widenThenAssert",
        data: { name: expression.name },
      });
    };

    return {
      Program() {
        scopes = context.sourceCode.scopeManager.scopes;
      },
      TSAsExpression: checkAssertion,
      TSTypeAssertion: checkAssertion,
    };
  },
});
