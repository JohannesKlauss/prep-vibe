import { parse } from "svelte/compiler";

export const MAX_COMPONENT_LINES = 500;
export const MAX_STATE_RUNES = 7;

function isStateRune(node) {
  if (node.type !== "CallExpression") return false;

  const callee = node.callee;

  if (callee.type === "Identifier") return callee.name === "$state";

  return (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    callee.object.name === "$state" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "raw"
  );
}

function collectStateRunes(node, result) {
  if (!(node instanceof Object)) return;

  if (isStateRune(node)) result.push(node);

  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) collectStateRunes(child, result);
    } else if (value instanceof Object) {
      collectStateRunes(value, result);
    }
  }
}

export function componentLimits(source, filename) {
  const lines = source
    ? source.split(/\r\n|\n|\r/).length - Number(/(?:\r\n|\n|\r)$/.test(source))
    : 0;

  const findings = [];

  if (lines > MAX_COMPONENT_LINES)
    findings.push({
      line: MAX_COMPONENT_LINES + 1,
      message: `Component has ${lines} lines (maximum ${MAX_COMPONENT_LINES}). Split the component by asking: who should own each piece of functionality?`,
    });

  const component = parse(source, { modern: true, filename });
  const runes = [];
  collectStateRunes(component.instance?.content, runes);

  if (runes.length > MAX_STATE_RUNES)
    findings.push({
      line: runes[MAX_STATE_RUNES].loc.start.line,
      message: `Component has ${runes.length} $state definitions (maximum ${MAX_STATE_RUNES}, including $state.raw). Independent state can multiply possible combinations and interactions, making behavior harder to test, brittle, and harder to extend. Split state by ownership and use stable contracts that support extension and substitutability (open–closed and Liskov substitution principles).`,
    });

  return findings;
}
