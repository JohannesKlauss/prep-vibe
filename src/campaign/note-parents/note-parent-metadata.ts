import * as v from "valibot";
import { isAlias, isMap, isPair, isScalar, isSeq, type Node, type Pair } from "yaml";
import { readFrontmatter } from "../notes/note-document";
import { readYamlProperties } from "../notes/note-properties";

type YamlMeaning = readonly (YamlMeaning | string | undefined)[];

function yamlMeaning(node: Node | Pair | null): YamlMeaning {
  if (isScalar(node)) {
    const text = Object.is(node.value, -0) ? "-0" : String(node.value);
    const encoded = v.is(v.bigint(), node.value) ? `${node.value}n` : JSON.stringify(node.value);

    return ["scalar", node.tag, node.anchor, text, encoded];
  }

  if (isAlias(node)) return ["alias", node.source];

  if (isPair<Node, Node>(node)) return [yamlMeaning(node.key), yamlMeaning(node.value)];

  if (isMap<Node, Node>(node)) return ["map", node.tag, node.anchor, node.items.map(yamlMeaning)];

  if (isSeq<Node | Pair>(node))
    return ["sequence", node.tag, node.anchor, node.items.map(yamlMeaning)];

  return ["empty"];
}

function surroundingMetadata(markdownLf: string) {
  const frontmatter = readFrontmatter(markdownLf);

  if (frontmatter?.format !== "yaml") return;

  const yaml = readYamlProperties(frontmatter.header);

  if (!yaml) return;

  const neighbors = yaml.items.filter(({ key }) => !isScalar(key) || key.value !== "parent");

  return JSON.stringify(neighbors.map(yamlMeaning));
}

export function preservesNoteMetadata(original: string, updated: string) {
  const before = surroundingMetadata(original);

  return before !== undefined && before === surroundingMetadata(updated);
}
