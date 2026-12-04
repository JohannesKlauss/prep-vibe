import { escapePfmText, serializePfmInline, serializePfmLink } from "./pfm-serialization";

type Inline =
  | { kind: "text" | "code"; text: string }
  | { kind: "strong" | "emphasis"; children: Inline[] }
  | { kind: "link"; destination: string; children: Inline[] };

type Part =
  | { kind: "inline"; content: Inline[] }
  | { kind: "paragraph"; content: Inline[] }
  | { kind: "block"; source: string };

export type RichPaste = { kind: "inline"; content: Inline[] } | { kind: "blocks"; source: string };

const omitted = new Set(["script", "style", "template", "noscript", "iframe", "object", "head"]);

const blocks = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "header",
  "main",
  "p",
  "pre",
  "section",
  "table",
  "tr",
]);

function isVisibleElement(node: Node): node is Element {
  return node instanceof Element && !omitted.has(node.localName) && !node.hasAttribute("hidden");
}

function plainText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? "";
  }

  if (node instanceof Element && !isVisibleElement(node)) {
    return "";
  }

  return Array.from(node.childNodes, plainText).join("");
}

function urlForLink(href: string) {
  const target = href.trim();

  return target &&
    !/[\s\p{Cc}]/u.test(target) &&
    (!/^[\w+.-]+:/.test(target) || /^(https?|mailto):/i.test(target))
    ? target
    : undefined;
}

function visibleText(inline: Inline): string {
  return "text" in inline ? inline.text : inline.children.map(visibleText).join("");
}

function escapeBlockStart(source: string, startsInsideLine = false) {
  // A line can look like Markdown only after adjacent HTML text runs are joined.
  return source.replace(
    /^( *)(#{1,6}(?=[ \t]|$)|[-+](?=[ \t]|$)|\d+[.)](?=[ \t]|$)|-{3,}(?=[ \t]*$))/gm,
    (match, indent: string, marker: string, offset: number) =>
      startsInsideLine && offset === 0
        ? match
        : indent + marker.slice(0, -1) + "\\" + marker.slice(-1),
  );
}

type InlineNeighbors = { before: string; after: string };

function followingText(text: readonly string[], neighbors: InlineNeighbors) {
  const following: string[] = [];
  let next = neighbors.after;

  for (let index = text.length - 1; index >= 0; index -= 1) {
    following[index] = next;
    next = text[index] || next;
  }

  return following;
}

function serializeLink(inline: Extract<Inline, { kind: "link" }>) {
  const label = serializeInline(inline.children);
  const trimmed = label.trim();

  return trimmed && !trimmed.includes("\n")
    ? label.replace(trimmed, () => serializePfmLink(trimmed, inline.destination, "pfm").source)
    : label;
}

function serializeRun(inline: Inline, neighbors: InlineNeighbors): string {
  switch (inline.kind) {
    case "text":
      return escapePfmText(inline.text);
    case "code":
      return inline.text ? serializePfmInline("inline-code", inline.text).source : "";
    case "strong":
    case "emphasis": {
      const label = serializeInline(inline.children);

      return label ? serializePfmInline(inline.kind, label, "pfm", neighbors).source : "";
    }

    case "link":
      return serializeLink(inline);
  }
}

function serializeInline(
  content: Inline[],
  neighbors: InlineNeighbors = { before: "", after: "" },
): string {
  const text = content.map(visibleText);
  const following = followingText(text, neighbors);
  let previous = neighbors.before;

  return content
    .map((inline, index) => {
      const source = serializeRun(inline, { before: previous, after: following[index] });
      previous = text[index] || previous;

      return source;
    })
    .join("");
}

export function serializeRichInline(
  paste: Extract<RichPaste, { kind: "inline" }>,
  before: string,
  after: string,
) {
  const source = serializeInline(paste.content, { before, after }).trim();

  return escapeBlockStart(source, !!before.trim());
}

function collectChildren(node: Node): Part[] {
  return Array.from(node.childNodes, collectNode).flat();
}

function paragraphSource(inlines: Inline[]) {
  return escapeBlockStart(serializeInline(inlines).trim());
}

function blocksFromParts(parts: Part[]) {
  const lines: string[] = [];
  let inlines: Inline[] = [];

  function append(source: string) {
    if (source) {
      lines.push(source);
    }
  }

  for (const part of parts) {
    if (part.kind === "inline") {
      inlines.push(...part.content);
      continue;
    }

    append(paragraphSource(inlines));
    inlines = [];
    append(part.kind === "block" ? part.source : paragraphSource(part.content));
  }

  append(paragraphSource(inlines));

  return lines;
}

function block(source: string): Part[] {
  return source ? [{ kind: "block", source }] : [];
}

function textPart(text: string): Part[] {
  return text ? [{ kind: "inline", content: [{ kind: "text", text }] }] : [];
}

function renderList(list: Element) {
  const ordered = list.localName === "ol";
  const start = list.getAttribute("start") ?? "";
  let number = /^\d{1,8}$/.test(start) ? Number(start) : 1;
  const items = [];

  for (const item of list.children) {
    if (item.localName !== "li") {
      continue;
    }

    const marker = ordered ? `${number++}. ` : "- ";

    const lines = blocksFromParts(collectChildren(item))
      .join("\n\n")
      .replace(/\n\n+(?=(?:[-+*]|\d+\.) )/g, "\n")
      .split("\n");

    const indent = " ".repeat(marker.length);

    items.push(
      marker + lines.map((line, index) => (index && line ? indent + line : line)).join("\n"),
    );
  }

  return block(items.join("\n").trimEnd());
}

type ElementStyle = { name: string; style: CSSStyleDeclaration | undefined };

function applyEmphasis({ name, style }: ElementStyle, children: Inline[]): Inline[] {
  const italic = name === "i" || name === "em" || /^(italic|oblique)/.test(style?.fontStyle ?? "");

  return italic && !children.every(({ kind }) => kind === "emphasis")
    ? [{ kind: "emphasis", children }]
    : children;
}

function applyStrength({ name, style }: ElementStyle, children: Inline[]): Inline[] {
  const bold = /^(b|strong)$/.test(name) || /^(bold|[6-9]00)$/.test(style?.fontWeight ?? "");

  return bold && !children.every(({ kind }) => kind === "strong")
    ? [{ kind: "strong", children }]
    : children;
}

function inlineForElement(element: Element, inlines: Inline[]): Inline[] {
  const name = element.localName;
  const style = element instanceof HTMLElement ? element.style : undefined;
  const formatting = { name, style };
  const content = applyStrength(formatting, applyEmphasis(formatting, inlines));
  const destination = name === "a" ? urlForLink(element.getAttribute("href") ?? "") : undefined;

  return destination ? [{ kind: "link", destination, children: content }] : content;
}

function renderHeading(name: string, children: Part[]) {
  const title = blocksFromParts(children)
    .join(" ")
    .replace(/\s*\n\s*/g, " ");

  return title ? block("#".repeat(Number(name[1])) + " " + title) : [];
}

function collectElementChildren(element: Element): Part[] {
  const name = element.localName;
  const children = collectChildren(element);

  if (/^h[1-6]$/.test(name)) {
    return renderHeading(name, children);
  }

  const onlyInline = children.every((part) => part.kind === "inline");

  if (name === "p" && onlyInline) {
    return [
      {
        kind: "paragraph",
        content: inlineForElement(
          element,
          children.flatMap((part) => part.content),
        ),
      },
    ];
  }

  if (blocks.has(name)) {
    return block(blocksFromParts(children).join("\n\n"));
  }

  if (onlyInline) {
    return [
      {
        kind: "inline",
        content: inlineForElement(
          element,
          children.flatMap((part) => part.content),
        ),
      },
    ];
  }

  return children;
}

function collectElement(element: Element): Part[] {
  switch (element.localName) {
    case "br":
      return textPart("\n");
    case "ul":
    case "ol":
      return renderList(element);
    case "code":
      return [
        {
          kind: "inline",
          content: [{ kind: "code", text: plainText(element).replace(/[\r\n]/g, " ") }],
        },
      ];
    case "img":
      return textPart(element.getAttribute("alt") ?? "");
    default:
      return collectElementChildren(element);
  }
}

function collectNode(node: Node): Part[] {
  if (node.nodeType === Node.TEXT_NODE) {
    return textPart((node.textContent ?? "").replace(/[\t\n\f\r ]+/g, " "));
  }

  return isVisibleElement(node) ? collectElement(node) : [];
}

export function convertClipboardHtml(document: Document, html: string): RichPaste | undefined {
  // Template contents stay inert, including scripts, embeds and resource URLs.
  const template = document.createElement("template");
  template.innerHTML = html;

  const parts = collectChildren(template.content);

  const visible = parts.filter(
    (part) => part.kind !== "inline" || part.content.some((inline) => visibleText(inline).trim()),
  );

  if (visible.length === 1 && visible[0].kind === "paragraph") {
    return visible[0].content.some((inline) => visibleText(inline).trim())
      ? { kind: "inline", content: visible[0].content }
      : undefined;
  }

  if (parts.every((part) => part.kind === "inline")) {
    const content = parts.flatMap((part) => part.content);

    return visible.length ? { kind: "inline", content } : undefined;
  }

  const source = blocksFromParts(parts).join("\n\n");

  return source ? { kind: "blocks", source } : undefined;
}
