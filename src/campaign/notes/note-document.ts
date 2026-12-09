function hasFrontmatterProperties(line: string, format: "yaml" | "toml") {
  if (format === "yaml") {
    return line.search(/:(?=[ \t]|$)/) > 0;
  }

  return line.indexOf("=") > 0 || (line.startsWith("[") && line.endsWith("]"));
}

export function readFrontmatter(source: string) {
  const opening = /^(?:[ \t]*\n)*(---|\+\+\+)[ \t]*\n/.exec(source);

  if (!opening) {
    return undefined;
  }

  const content = source.slice(opening[0].length);
  const format = opening[1] === "---" ? "yaml" : "toml";

  const closing = (
    format === "yaml" ? /(?<=^|\n)(?:---|\.\.\.) *(?=\n|$)/ : /(?<=^|\n)\+\+\+ *(?=\n|$)/
  ).exec(content);

  if (!closing) {
    return undefined;
  }

  // Keep this recognition rule in sync with read_catalog_properties in the Rust catalog.
  const header = content.slice(0, closing.index);

  const first = header
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("#"));

  return first && hasFrontmatterProperties(first, format)
    ? {
        format,
        header,
        start: opening[0].length,
        end: opening[0].length + closing.index + closing[0].length,
      }
    : undefined;
}
