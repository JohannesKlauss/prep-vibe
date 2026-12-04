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

function plainText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? "";
  }

  if (node instanceof Element && (omitted.has(node.localName) || node.hasAttribute("hidden"))) {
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

function serializeInline(content: Inline[], before = "", after = ""): string {
  const text = content.map(visibleText);

  const following: string[] = [];
  let previous = before;
  let next = after;

  for (let index = text.length - 1; index >= 0; index -= 1) {
    following[index] = next;
    next = text[index] || next;
  }

  return content
    .map((inline, index) => {
      const left = previous;
      const right = following[index];
      previous = text[index] || previous;

      switch (inline.kind) {
        case "text":
          return escapePfmText(inline.text);
        case "code":
          return inline.text ? serializePfmInline("inline-code", inline.text).source : "";
        case "strong":
        case "emphasis": {
          const label = serializeInline(inline.children);

          return label
            ? serializePfmInline(inline.kind, label, "pfm", { before: left, after: right }).source
            : "";
        }

        case "link": {
          const label = serializeInline(inline.children);
          const trimmed = label.trim();

          return trimmed && !trimmed.includes("\n")
            ? label.replace(
                trimmed,
                () => serializePfmLink(trimmed, inline.destination, "pfm").source,
              )
            : label;
        }
      }
    })
    .join("");
}

export function serializeRichInline(
  paste: Extract<RichPaste, { kind: "inline" }>,
  before: string,
  after: string,
) {
  const source = serializeInline(paste.content, before, after).trim();

  return escapeBlockStart(source, !!before.trim());
}

function collectChildren(node: Node): Part[] {
  return Array.from(node.childNodes, collectNode).flat();
}

function blocksFromParts(parts: Part[]) {
  const lines: string[] = [];
  let inlines: Inline[] = [];

  function flush() {
    const paragraph = escapeBlockStart(serializeInline(inlines).trim());

    if (paragraph) {
      lines.push(paragraph);
    }

    inlines = [];
  }

  for (const part of parts) {
    if (part.kind === "inline") {
      inlines.push(...part.content);
    } else {
      flush();

      const source =
        part.kind === "block"
          ? part.source
          : escapeBlockStart(serializeInline(part.content).trim());

      if (source) {
        lines.push(source);
      }
    }
  }

  flush();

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

function inlineForElement(element: Element, inlines: Inline[]) {
  const name = element.localName;
  const style = element instanceof HTMLElement ? element.style : undefined;

  const bold =
    name === "b" || name === "strong" || /^(bold|[6-9]00)$/.test(style?.fontWeight ?? "");

  const italic = name === "i" || name === "em" || /^(italic|oblique)/.test(style?.fontStyle ?? "");

  let content = inlines;

  if (italic && !content.every(({ kind }) => kind === "emphasis")) {
    content = [{ kind: "emphasis", children: content }];
  }

  if (bold && !content.every(({ kind }) => kind === "strong")) {
    content = [{ kind: "strong", children: content }];
  }

  const destination = name === "a" ? urlForLink(element.getAttribute("href") ?? "") : undefined;

  return destination ? [{ kind: "link" as const, destination, children: content }] : content;
}

function collectNode(node: Node): Part[] {
  if (node.nodeType === Node.TEXT_NODE) {
    return textPart((node.textContent ?? "").replace(/[\t\n\f\r ]+/g, " "));
  }

  if (!(node instanceof Element) || omitted.has(node.localName) || node.hasAttribute("hidden")) {
    return [];
  }

  const name = node.localName;

  switch (name) {
    case "br":
      return textPart("\n");
    case "ul":
    case "ol":
      return renderList(node);
    case "code":
      return [
        {
          kind: "inline",
          content: [{ kind: "code", text: plainText(node).replace(/[\r\n]/g, " ") }],
        },
      ];
    case "img":
      return textPart(node.getAttribute("alt") ?? "");
  }

  const children = collectChildren(node);

  if (/^h[1-6]$/.test(name)) {
    const title = blocksFromParts(children)
      .join(" ")
      .replace(/\s*\n\s*/g, " ");

    return title ? block("#".repeat(Number(name[1])) + " " + title) : [];
  }

  if (name === "p" && children.every((part) => part.kind === "inline")) {
    return [
      {
        kind: "paragraph",
        content: inlineForElement(
          node,
          children.flatMap((part) => part.content),
        ),
      },
    ];
  }

  if (blocks.has(name)) {
    return block(blocksFromParts(children).join("\n\n"));
  }

  if (children.every((part) => part.kind === "inline")) {
    return [
      {
        kind: "inline",
        content: inlineForElement(
          node,
          children.flatMap((part) => part.content),
        ),
      },
    ];
  }

  return children;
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
