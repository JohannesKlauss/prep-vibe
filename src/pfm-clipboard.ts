import { escapePfmText, serializePfmInline, serializePfmLink } from "./pfm-serialization";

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

  if (node instanceof Element && omitted.has(node.localName)) {
    return "";
  }

  return Array.from(node.childNodes, plainText).join("");
}

function nestedBlock(source: string) {
  return source.trim() ? "\n\n" + source.trim() + "\n\n" : "";
}

function urlForLink(href: string) {
  const target = href.trim();

  return target &&
    !/[\s\p{Cc}]/u.test(target) &&
    (!/^[\w+.-]+:/.test(target) || /^(https?|mailto):/i.test(target))
    ? target
    : undefined;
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

    const lines = renderChildren(item)
      .trim()
      .replace(/\n\n+(?=(?:[-+*]|\d+\.) )/g, "\n")
      .split("\n");

    const indent = " ".repeat(marker.length);

    items.push(
      marker + lines.map((line, index) => (index && line ? indent + line : line)).join("\n"),
    );
  }

  return nestedBlock(items.join("\n"));
}

function renderChildren(node: Node): string {
  return Array.from(node.childNodes, renderNode).join("");
}

function renderNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return escapePfmText((node.textContent ?? "").replace(/[\t\n\f\r ]+/g, " ")).replace(
      /^( *)([-+#=]+|\d+[.)])(?= |$)/,
      (_all, spaces: string, token: string) => spaces + token.slice(0, -1) + "\\" + token.slice(-1),
    );
  }

  if (!(node instanceof Element)) {
    return "";
  }

  const element = node;
  const name = element.localName;

  if (omitted.has(name) || element.hasAttribute("hidden")) {
    return "";
  }

  if (name === "br") {
    return "\n";
  }

  if (name === "ul" || name === "ol") {
    return renderList(element);
  }

  if (name === "code") {
    const text = plainText(element).replace(/[\r\n]/g, " ");

    return text ? serializePfmInline("inline-code", text).source : "";
  }

  if (name === "img") {
    return escapePfmText(element.getAttribute("alt") ?? "");
  }

  let source = renderChildren(node);

  if (/^h[1-6]$/.test(name)) {
    const title = source.trim().replace(/\s*\n\s*/g, " ");

    return title ? nestedBlock("#".repeat(Number(name[1])) + " " + title) : "";
  }

  if (blocks.has(name)) {
    return nestedBlock(source);
  }

  const style = element instanceof HTMLElement ? element.style : undefined;

  const bold =
    name === "b" || name === "strong" || /^(bold|[6-9]00)$/.test(style?.fontWeight ?? "");

  const italic = name === "i" || name === "em" || /^(italic|oblique)/.test(style?.fontStyle ?? "");

  if (bold || italic) {
    source = source
      .split("\n")
      .map((line) => {
        const emphasis = italic ? serializePfmInline("emphasis", line, "pfm").source : line;

        return bold ? serializePfmInline("strong", emphasis, "pfm").source : emphasis;
      })
      .join("\n");
  }

  if (name === "a") {
    const url = urlForLink(element.getAttribute("href") ?? "");
    const label = source.trim();

    if (url && label && !label.includes("\n")) {
      const start = source.indexOf(label);
      source =
        source.slice(0, start) +
        serializePfmLink(label, url, "pfm").source +
        source.slice(start + label.length);
    }
  }

  return source;
}

export function convertClipboardHtml(document: Document, html: string) {
  // Template contents stay inert, including scripts, embeds and resource URLs.
  const template = document.createElement("template");
  template.innerHTML = html;

  return (
    renderChildren(template.content)
      .replace(/ +\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() || undefined
  );
}
