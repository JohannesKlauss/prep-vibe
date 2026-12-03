import type { SourceRange } from "./pfm";

type InlinePfm = { source: string; content: SourceRange };

export type PfmInlineAction = "strong" | "emphasis" | "inline-code";

function surround(content: string, before: string, after: string): InlinePfm {
  return {
    source: before + content + after,
    content: { fromUtf16: before.length, toUtf16: before.length + content.length },
  };
}

export function escapePfmText(content: string) {
  return content.replace(/[\\_`*~$[\]{}<>^|:]|&(?=(?:#\w+|\w+);)/g, "\\$&");
}

export function serializePfmInline(
  action: PfmInlineAction,
  content: string,
  contentType: "text" | "pfm" = "text",
): InlinePfm {
  const serialize = contentType === "text" ? escapePfmText : (text: string) => text;

  if (action === "inline-code") {
    let count = 1;

    for (const match of content.matchAll(/`+/g)) {
      count = Math.max(count, match[0].length + 1);
    }

    const delimiter = "`".repeat(count);
    const padding = /^[ `]|[ `]$/.test(content) && !!content.trim() ? " " : "";

    return surround(content, delimiter + padding, padding + delimiter);
  }

  const delimiter = action === "strong" ? "*" : "_";
  const text = content.trim();

  if (!content) {
    return surround("", delimiter, delimiter);
  }

  if (!text || text.includes("\n")) {
    return surround(serialize(content), "", "");
  }

  const from = content.indexOf(text);

  return surround(
    serialize(text),
    content.slice(0, from) + delimiter,
    delimiter + content.slice(from + text.length),
  );
}

export function serializePfmLink(
  label: string,
  destination: string,
  labelType: "text" | "pfm" = "text",
): InlinePfm {
  const target = destination.replace(/[<>\\\r\n]/g, encodeURIComponent);

  return surround(labelType === "text" ? escapePfmText(label) : label, "[", `](<${target}>)`);
}
