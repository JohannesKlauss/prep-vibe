/* One Markdown buffer backs both editor representations. Selections use Markdown offsets. */
(() => {
  const escape = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
    );

  const linkPattern = /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]|\[([^\]\n]+)\]\(([^)\n]+)\)/g;

  const path = (note) => note.path || note.folder + "/" + note.title + ".md";
  const displayPath = (note) => path(note).replace("/", " / ");

  const decode = (value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };

  function normalize(value) {
    const parts = [];

    for (const piece of value.split("/")) {
      if (piece === "..") parts.pop();
      else if (piece && piece !== ".") parts.push(piece);
    }

    return parts.join("/");
  }

  function relative(from, to) {
    const origin = path(from).split("/").slice(0, -1);
    const target = path(to).split("/");

    while (origin.length && origin[0] === target[0]) {
      origin.shift();
      target.shift();
    }

    const encodeSegment = (segment) =>
      encodeURIComponent(segment).replace(/[()]/g, (character) =>
        character === "(" ? "%28" : "%29",
      );

    return (
      (origin.length ? "../".repeat(origin.length) : "./") + target.map(encodeSegment).join("/")
    );
  }

  function rawLink(from, to, label = to.title) {
    return "[" + label + "](" + relative(from, to) + ")";
  }

  function resolve(link, from, allNotes) {
    const { target, wiki } = link;
    const entries = Object.entries(allNotes);
    const qualified = !wiki || target.includes("/");
    const decoded = decode(target);

    const file = wiki
      ? decoded.replace(/(?:\.md)?$/i, ".md")
      : normalize(path(from).split("/").slice(0, -1).join("/") + "/" + decoded);

    const candidatePath = ([, note]) => path(note);

    if (qualified) {
      const exact = entries.filter((entry) => candidatePath(entry) === file);

      if (exact.length) return exact;

      return entries.filter((entry) => candidatePath(entry).toLowerCase() === file.toLowerCase());
    }

    return entries.filter(
      ([, note]) => note.title.toLowerCase() === decoded.replace(/\.md$/i, "").toLowerCase(),
    );
  }

  function links(text) {
    return Array.from(text.matchAll(linkPattern), (match) => {
      const [raw, wikiTarget, wikiLabel, markdownLabel, markdownTarget] = match;
      const wiki = Boolean(wikiTarget);
      const target = wikiTarget || markdownTarget;
      const label = wikiLabel || markdownLabel || wikiTarget;
      const leading = wiki ? 2 + (wikiLabel ? wikiTarget.length + 1 : 0) : 1;

      return {
        raw,
        wiki,
        target,
        label,
        start: match.index,
        end: match.index + raw.length,
        leading,
      };
    });
  }

  function getLines(text) {
    const rawLines = text.split("\n");
    let offset = 0;

    return rawLines.map((raw, index) => {
      const prefix = raw.match(/^#{1,2} /)?.[0] || "";

      const emptyBody =
        !raw &&
        (index === rawLines.length - 1 ||
          (/^## /.test(rawLines[index - 1] || "") && /^#{1,2} /.test(rawLines[index + 1] || "")));

      const line = { index, offset, raw, prefix, emptyBody, body: raw.slice(prefix.length) };
      offset += raw.length + 1;

      return line;
    });
  }

  function paintRun(text, absolute, selection) {
    if (!selection || selection.start === selection.end) return escape(text);
    const low = Math.max(0, selection.start - absolute);
    const high = Math.min(text.length, selection.end - absolute);

    if (low >= high) return escape(text);

    return (
      escape(text.slice(0, low)) +
      '<mark class="design-selection">' +
      escape(text.slice(low, high)) +
      "</mark>" +
      escape(text.slice(high))
    );
  }

  function formatted(text, note, allNotes, selection) {
    return getLines(text)
      .map((line) => {
        const tag = line.prefix === "# " ? "h1" : line.prefix === "## " ? "h2" : "p";
        const offset = line.offset + line.prefix.length;
        let html = "";
        let cursor = 0;

        for (const link of links(line.body)) {
          const matches = resolve(link, note, allNotes);

          const kind =
            matches.length > 1 ? "ambiguous" : matches.length ? "resolved" : "unresolved";

          html += paintRun(line.body.slice(cursor, link.start), offset + cursor, selection);
          html +=
            '<span class="link-text" data-link="' +
            (offset + link.start) +
            '" data-raw="' +
            escape(link.raw) +
            '" data-kind="' +
            kind +
            '">' +
            paintRun(link.label, offset + link.start + link.leading, selection) +
            "</span>";
          cursor = link.end;
        }

        html += paintRun(line.body.slice(cursor), offset + cursor, selection);

        if (!html) html = "<br>";
        const classes = line.emptyBody ? "empty-body" : !line.raw ? "blank-line" : "";

        return (
          "<" +
          tag +
          ' data-line="' +
          line.index +
          '"' +
          (classes ? ' class="' + classes + '"' : "") +
          ">" +
          html +
          "</" +
          tag +
          ">"
        );
      })
      .join("");
  }

  function sourcePaint(text, selection) {
    return getLines(text)
      .map((line) => {
        const contents = line.raw ? paintRun(line.raw, line.offset, selection) : "&#8203;";

        return (
          '<span class="source-line' + (line.prefix ? " heading" : "") + '">' + contents + "</span>"
        );
      })
      .join("");
  }

  function lineMap(line) {
    let visible = 0;
    let raw = line.prefix.length;
    const spans = [];
    const lineLinks = links(line.body);

    for (const link of lineLinks) {
      const start = line.prefix.length + link.start;
      visible += start - raw;
      spans.push({
        visible,
        start,
        end: line.prefix.length + link.end,
        label: link.label.length,
        leading: link.leading,
      });
      visible += link.label.length;
      raw = line.prefix.length + link.end;
    }

    return spans;
  }

  function visibleToRaw(line, visible) {
    let shift = line.prefix.length;

    for (const span of lineMap(line)) {
      if (visible <= span.visible) return Math.min(line.raw.length, visible + shift);
      const end = span.visible + span.label;

      if (visible < end) return span.start + span.leading + visible - span.visible;
      shift = span.end - end;
    }

    return Math.min(line.raw.length, visible + shift);
  }

  function rawToVisible(line, raw) {
    let shift = line.prefix.length;

    for (const span of lineMap(line)) {
      if (raw <= span.start) break;

      if (raw < span.end)
        return span.visible + Math.max(0, Math.min(span.label, raw - span.start - span.leading));
      shift = span.end - span.visible - span.label;
    }

    return Math.max(0, raw - shift);
  }

  function nodePoint(root, position) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();

    while (node) {
      if (position <= node.length) return [node, position];
      position -= node.length;
      node = walker.nextNode();
    }

    return [root, root.childNodes.length];
  }

  function readPoint(root, lines, node, offset) {
    if (node === root) {
      return offset < lines.length
        ? lines[offset].offset + lines[offset].prefix.length
        : lines.at(-1).offset + lines.at(-1).raw.length;
    }

    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const block = element.closest("[data-line]");

    if (!block) return null;
    const line = lines[Number(block.dataset.line)];

    if (!line) return null;
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(node, offset);

    return line.offset + visibleToRaw(line, range.toString().length);
  }

  function selectionFrom(root, text) {
    const selection = window.getSelection();

    if (
      !selection?.anchorNode ||
      !root.contains(selection.anchorNode) ||
      !root.contains(selection.focusNode)
    )
      return null;
    const lines = getLines(text);
    const anchor = readPoint(root, lines, selection.anchorNode, selection.anchorOffset);
    const focus = readPoint(root, lines, selection.focusNode, selection.focusOffset);

    if (anchor === null || focus === null) return null;

    return {
      start: Math.min(anchor, focus),
      end: Math.max(anchor, focus),
      direction: anchor > focus ? "backward" : "forward",
    };
  }

  function rangeFor(root, text, span) {
    const lines = getLines(text);

    const point = (offset) => {
      let line = lines.find((row) => offset <= row.offset + row.raw.length) || lines.at(-1);

      if (!line.raw && !line.emptyBody) {
        line = lines.slice(line.index + 1).find((row) => row.raw || row.emptyBody) || lines.at(-1);
      }

      const block = root.children[line.index];

      const link = links(line.body).find(
        (item) => line.offset + line.prefix.length + item.end === offset,
      );

      if (link) {
        const absolute = line.offset + line.prefix.length + link.start;
        const linkNode = block.querySelector('[data-link="' + absolute + '"]');

        if (linkNode) return [block, Array.prototype.indexOf.call(block.childNodes, linkNode) + 1];
      }

      return nodePoint(block, rawToVisible(line, offset - line.offset));
    };

    const [startNode, startOffset] = point(span.start);
    const [endNode, endOffset] = point(span.end);
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);

    return range;
  }

  function putSelection(root, text, span) {
    const range = rangeFor(root, text, span);
    const selection = window.getSelection();

    if (span.direction === "backward" && selection.setBaseAndExtent) {
      selection.setBaseAndExtent(
        range.endContainer,
        range.endOffset,
        range.startContainer,
        range.startOffset,
      );
    } else {
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  function serialize(root, oldText) {
    const lines = getLines(oldText);

    const valueOf = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
      const original = node.dataset?.raw;

      if (original) {
        const link = links(original)[0];
        const label = node.textContent;

        if (link && label === link.label) return original;

        if (link && label && !/[\[\]\n]/.test(label)) {
          node.dataset.raw = link.wiki
            ? "[[" + link.target + "|" + label + "]]"
            : "[" + label + "](" + link.target + ")";

          return node.dataset.raw;
        }
      }

      return Array.from(node.childNodes, valueOf).join("");
    };

    return Array.from(root.childNodes, (node) => {
      const previous = lines[Number(node.dataset?.line)];

      return (previous?.prefix || "") + valueOf(node);
    }).join("\n");
  }

  function reindexLinks(root, text) {
    const lines = getLines(text);

    for (const block of root.children) {
      const line = lines[Number(block.dataset.line)];

      if (!line) continue;
      const inline = links(line.raw);
      let consumed = 0;

      for (const node of block.querySelectorAll("[data-link]")) {
        const index = inline.findIndex(
          (link, index) => index >= consumed && link.raw === node.dataset.raw,
        );

        if (index < 0) continue;
        node.dataset.link = line.offset + inline[index].start;
        consumed = index + 1;
      }
    }
  }

  window.PrepVibeEditor = {
    escape,
    path,
    displayPath,
    relative,
    rawLink,
    resolve,
    links,
    getLines,
    formatted,
    sourcePaint,
    selectionFrom,
    rangeFor,
    putSelection,
    serialize,
    reindexLinks,
  };
})();
