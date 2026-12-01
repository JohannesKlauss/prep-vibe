"use strict";

const sessionPath = "Sessions/Signal at Glass Station.md";
const npcPath = "NPCs/Relay Custodian.md";
const roomPath = "Rooms/The Relay Gallery.md";
const voicePath = "Rooms/Voice Archive.md";
const opening = "The relay repeats a status report from a sealed gallery. Ask each character what they expect the station to have saved for them.";
const beat = "The dock lights return in pairs. The custodian greets the crew over a speaker but does not open the gallery door.";
const addition = "The recording says **their names**.";
const recordingSelection = { id: "recording", start: "The recording says ".length, end: "The recording says their names".length };
const arrangements = {
  A: { title: "Inline editor", detail: "Rendered text with notes rail", icon: "panel" },
  B: { title: "Side-by-side", detail: "Markdown source and live preview", icon: "layout" },
  C: { title: "Focused paragraph", detail: "One Markdown paragraph in context", icon: "write" }
};

const notes = new Map([
  [sessionPath, { path: sessionPath, title: "Signal at Glass Station", blocks: [
    { id: "opening", type: "paragraph", raw: opening },
    { id: "beat-heading", type: "heading", raw: "Opening Beat" },
    { id: "beat", type: "paragraph", raw: beat },
    { id: "recording", type: "paragraph", raw: addition },
    { id: "custodian", type: "reference", raw: "[[NPCs/Relay Custodian]]" }
  ] }],
  [npcPath, { path: npcPath, title: "Relay Custodian", blocks: [
    { id: "npc-intro", type: "paragraph", raw: "The station caretaker wants someone to witness the last broadcast." }
  ] }],
  [roomPath, { path: roomPath, title: "The Relay Gallery", blocks: [
    { id: "room-intro", type: "paragraph", raw: "" }
  ] }]
]);

const workbench = document.getElementById("workbench");
const workspace = document.getElementById("workspace");
const rail = document.getElementById("notes-rail");
const tree = document.getElementById("note-tree");
const content = document.getElementById("editor-content");
const comparison = document.getElementById("comparison");
const guide = document.getElementById("stage-guide");
const status = document.getElementById("editor-status");
const picker = document.getElementById("picker");
const pickerSearch = document.getElementById("picker-search");
const pickerResults = document.getElementById("picker-results");
const demoQuery = document.createElement("button");
demoQuery.type = "button";
demoQuery.className = "guide-button picker-demo";
demoQuery.dataset.command = "demo-query";
picker.querySelector(".picker-foot").append(demoQuery);

let stage = "write";
let layout = "A";
let sourceOnly = false;
let comparing = false;
let notePath = sessionPath;
let place = { ...recordingSelection };
let restored = null;
let presetSelection = true;
let pendingMarks = null;
let pickerState = null;
let nextId = 0;
const history = [];
const folded = new Set(["Notes"]);

function note() {
  return notes.get(notePath);
}

function blockId() {
  nextId += 1;
  return "block-" + nextId;
}

function icon(name) {
  return '<svg class="od-icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
}

function escapeHtml(value) {
  const special = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value).replace(/[&<>"']/g, character => special[character]);
}

function baseTitle(path) {
  return path.split("/").at(-1).replace(/\.md$/i, "");
}

function resolveTarget(target, from, wiki = false) {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // Preserve malformed destinations as missing note links.
  }
  const route = wiki ? [] : from.split("/").slice(0, -1);
  for (const part of decoded.split("/")) {
    if (part === "..") route.pop();
    else if (part !== "." && part) route.push(part);
  }
  const normalized = route.join("/");
  return /\.md$/i.test(normalized) ? normalized : normalized + ".md";
}

function relativeTarget(from, to) {
  const origin = from.split("/").slice(0, -1);
  const target = to.split("/");
  while (origin.length && origin[0] === target[0]) {
    origin.shift();
    target.shift();
  }
  return "../".repeat(origin.length) + target.map(encodeURIComponent).join("/");
}

function inlineRuns(raw) {
  const pattern = /\[\[([^\]\n]+)\]\]|\[([^\]\n]+)\]\(([^)\n]+)\)|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
  const runs = [];
  let cursor = 0;
  let visible = 0;
  function add(text, from, to, textFrom, attributes = {}) {
    runs.push({ text, from, to, textFrom, start: visible, end: visible + text.length, ...attributes });
    visible += text.length;
  }
  for (const match of raw.matchAll(pattern)) {
    const [token, wiki, label, target, both, bold, italic] = match;
    const from = match.index;
    const to = from + token.length;
    if (from > cursor) add(raw.slice(cursor, from), cursor, from, cursor);
    if (wiki) {
      const title = baseTitle(wiki);
      add(title, from, to, from + 2 + wiki.lastIndexOf("/") + 1, { target: wiki, wiki: true });
    } else if (label) {
      add(label, from, to, from + 1, { target });
    } else {
      const count = both ? 3 : bold ? 2 : 1;
      add(both || bold || italic, from, to, from + count, { bold: Boolean(both || bold), italic: Boolean(both || italic) });
    }
    cursor = to;
  }
  if (cursor < raw.length) add(raw.slice(cursor), cursor, raw.length, cursor);
  return runs;
}

function visibleLength(raw) {
  return inlineRuns(raw).at(-1)?.end || 0;
}

function rawOffset(raw, offset) {
  if (offset <= 0) return 0;
  for (const run of inlineRuns(raw)) {
    if (offset === run.end) return run.to;
    if (offset < run.end) return run.textFrom + offset - run.start;
  }
  return raw.length;
}

function visibleOffset(raw, offset) {
  const run = inlineRuns(raw).find(item => offset <= item.to);
  if (!run) return visibleLength(raw);
  return run.start + Math.max(0, Math.min(run.text.length, offset - run.textFrom));
}

function inlineHtml(raw, path, showPreset = false, interactive = true) {
  return inlineRuns(raw).map(run => {
    let html = escapeHtml(run.text);
    if (run.target) {
      const destination = resolveTarget(run.target, path, run.wiki);
      const missing = !notes.has(destination);
      const title = missing ? "Missing note: " + destination : destination;
      if (!interactive) return '<span class="note-link' + (missing ? " is-missing" : "") + '">' + html + "</span>";
      html = '<a class="note-link' + (missing ? " is-missing" : "") + '" href="#' +
        escapeHtml(encodeURIComponent(destination)) + '" data-link="' + escapeHtml(destination) +
        '" title="' + escapeHtml(title) + '"' +
        (missing ? ' aria-label="' + escapeHtml(run.text + ", missing note") + '"' : "") + ">" + html + "</a>";
    } else {
      if (run.italic) html = "<em>" + html + "</em>";
      if (run.bold) html = "<strong" + (showPreset ? ' class="preset-selection"' : "") + ">" + html + "</strong>";
    }
    return html;
  }).join("");
}

function markupFromElement(element) {
  return Array.from(element.childNodes, node => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeType !== Node.ELEMENT_NODE || node.classList.contains("restore-anchor")) return "";
    const inner = markupFromElement(node);
    if (node.matches("strong, b")) return "**" + inner + "**";
    if (node.matches("em, i")) return "*" + inner + "*";
    if (node.matches("br")) return element.childNodes.length === 1 ? "" : "\n";
    if (node.matches(".note-link")) {
      const existing = inlineRuns(note().blocks.find(block => block.id === element.dataset.block)?.raw || "")
        .find(run => run.target && resolveTarget(run.target, notePath, run.wiki) === node.dataset.link && run.text === inner);
      if (existing?.wiki) return "[[" + existing.target + "]]";
      return "[" + inner + "](" + relativeTarget(notePath, node.dataset.link) + ")";
    }
    return node.matches("div") && node.previousSibling ? "\n" + inner : inner;
  }).join("");
}

function sourceDocument(current) {
  if (current.source) return current.source;
  let text = "# " + current.title;
  const parts = [];
  for (const block of current.blocks) {
    text += "\n\n";
    if (block.type === "heading") text += "## ";
    const from = text.length;
    text += block.raw;
    parts.push({ id: block.id, from, to: text.length });
  }
  return { text, parts };
}

function readSource(text) {
  const current = note();
  const head = text.match(/^# ([^\n]*)\n*/);
  if (head) current.title = head[1] || baseTitle(current.path);
  const from = head?.[0].length || 0;
  const previous = current.blocks;
  const parts = [];
  const blocks = [];
  const paragraphs = /[\s\S]+?(?=\n[\t ]*\n|$)/g;
  for (const match of text.slice(from).matchAll(paragraphs)) {
    const chunk = match[0].replace(/^\n+/, "");
    const prefix = chunk.match(/^#{1,6} /)?.[0] || "";
    const raw = chunk.slice(prefix.length);
    if (!raw) continue;
    const prior = previous[blocks.length];
    const type = prefix ? "heading" : prior?.type === "reference" ? "reference" : "paragraph";
    const id = prior?.type === type ? prior.id : blockId();
    const start = from + match.index + match[0].length - chunk.length + prefix.length;
    blocks.push({ id, type, raw });
    parts.push({ id, from: start, to: start + raw.length });
  }
  if (!blocks.some(block => block.type !== "heading")) {
    const id = previous.find(block => block.type === "paragraph")?.id || blockId();
    blocks.push({ id, type: "paragraph", raw: "" });
    parts.push({ id, from: text.length, to: text.length });
  }
  current.blocks = blocks;
  current.source = { text, parts };
}

function updateBlock(block, raw) {
  block.raw = raw;
  delete note().source;
}

function safePlace(location = place) {
  const block = note().blocks.find(item => item.id === location?.id && item.type !== "heading")
    || note().blocks.find(item => item.type !== "heading");
  const max = visibleLength(block.raw);
  return {
    id: block.id,
    start: Math.max(0, Math.min(max, location?.id === block.id ? location.start : 0)),
    end: Math.max(0, Math.min(max, location?.id === block.id ? location.end : 0))
  };
}

function atOpening() {
  const block = note().blocks.find(item => item.id === "opening") || note().blocks.find(item => item.type !== "heading");
  const offset = Math.min(opening.length, visibleLength(block.raw));
  return { id: block.id, start: offset, end: offset };
}

function offsetIn(element, point, offset) {
  const range = document.createRange();
  range.selectNodeContents(element);
  range.setEnd(point, offset);
  return range.toString().length;
}

function domPoint(element, offset) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (offset <= current.length) return [current, offset];
    offset -= current.length;
    current = walker.nextNode();
  }
  return [element, element.childNodes.length];
}

function placeFromSource(element) {
  const { parts } = sourceDocument(note());
  const position = element.selectionStart;
  const part = parts.findLast(item => item.from <= position) || parts[0];
  const block = note().blocks.find(item => item.id === part?.id);
  if (!block || block.type === "heading") return safePlace();
  return {
    id: block.id,
    start: visibleOffset(block.raw, Math.max(0, position - part.from)),
    end: visibleOffset(block.raw, Math.max(0, Math.min(part.to, element.selectionEnd) - part.from)),
    sourceStart: position,
    sourceEnd: element.selectionEnd,
    direction: element.selectionDirection
  };
}

function capturePlace() {
  const active = document.activeElement;
  if (active?.matches(".source-input") && content.contains(active)) {
    place = placeFromSource(active);
    return place;
  }
  if (active?.matches(".focus-block") && content.contains(active)) {
    const block = note().blocks.find(item => item.id === active.dataset.block);
    if (block) {
      place = {
        id: block.id,
        start: visibleOffset(block.raw, active.selectionStart),
        end: visibleOffset(block.raw, active.selectionEnd),
        blockStart: active.selectionStart,
        blockEnd: active.selectionEnd,
        direction: active.selectionDirection
      };
    }
    return place;
  }
  const selection = document.getSelection();
  if (!selection?.rangeCount) return place;
  const range = selection.getRangeAt(0);
  const start = range.startContainer.parentElement?.closest("[data-block][contenteditable]");
  const end = range.endContainer.parentElement?.closest("[data-block][contenteditable]");
  const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? range.startContainer.closest("[data-block][contenteditable]") : start;
  const endElement = range.endContainer.nodeType === Node.ELEMENT_NODE
    ? range.endContainer.closest("[data-block][contenteditable]") : end;
  if (!startElement || startElement !== endElement || !content.contains(startElement)) return place;
  place = {
    id: startElement.dataset.block,
    start: offsetIn(startElement, range.startContainer, range.startOffset),
    end: offsetIn(startElement, range.endContainer, range.endOffset),
    direction: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset ? "backward" : "forward"
  };
  return place;
}

function applyPlace(location, exact = false) {
  const normalized = safePlace(location);
  const block = note().blocks.find(item => item.id === normalized.id);
  const raw = content.querySelector(".source-input");
  if (raw) {
    const part = sourceDocument(note()).parts.find(item => item.id === block.id);
    raw.focus({ preventScroll: true });
    const from = exact && location?.sourceStart !== undefined ? location.sourceStart : (part?.from || 0) + rawOffset(block.raw, normalized.start);
    const to = exact && location?.sourceEnd !== undefined ? location.sourceEnd : (part?.from || 0) + rawOffset(block.raw, normalized.end);
    raw.setSelectionRange(from, to, location?.direction);
    return;
  }
  const element = Array.from(content.querySelectorAll("[data-block]")).find(item =>
    item.dataset.block === normalized.id && item.matches("[contenteditable], .focus-block")
  );
  if (!element) return;
  element.focus({ preventScroll: true });
  if (element.matches(".focus-block")) {
    const from = exact && location?.blockStart !== undefined ? location.blockStart : rawOffset(block.raw, normalized.start);
    const to = exact && location?.blockEnd !== undefined ? location.blockEnd : rawOffset(block.raw, normalized.end);
    element.setSelectionRange(from, to, location?.direction);
    return;
  }
  const [startNode, start] = domPoint(element, normalized.start);
  const [endNode, end] = domPoint(element, normalized.end);
  const selection = document.getSelection();
  if (location?.direction === "backward") selection.setBaseAndExtent(endNode, end, startNode, start);
  else selection.setBaseAndExtent(startNode, start, endNode, end);
}

function scrollSnapshot() {
  return {
    writing: content.querySelector(".writing-scroll")?.scrollTop || 0,
    raw: content.querySelector(".source-input")?.scrollTop || 0,
    rawLeft: content.querySelector(".source-input")?.scrollLeft || 0,
    rail: rail.scrollTop
  };
}

function applyScroll(scroll) {
  if (!scroll) return;
  const writing = content.querySelector(".writing-scroll");
  const raw = content.querySelector(".source-input");
  if (writing) writing.scrollTop = scroll.writing;
  if (raw) {
    raw.scrollTop = scroll.raw;
    raw.scrollLeft = scroll.rawLeft;
  }
  rail.scrollTop = scroll.rail;
}

function bookmark() {
  return { path: notePath, place: { ...capturePlace() }, scroll: scrollSnapshot(), layout, sourceOnly };
}

function linkAtCaret() {
  const block = note().blocks.find(item => item.id === place?.id);
  const run = inlineRuns(block?.raw || "").find(item => item.target && (
    place.start === place.end ? place.start >= item.start && place.start <= item.end
      : place.start < item.end && place.end > item.start
  ));
  return run ? resolveTarget(run.target, notePath, run.wiki) : null;
}

function renderTree() {
  const folders = ["Sessions", "NPCs", "Rooms", "Notes"];
  tree.innerHTML = folders.map(folder => {
    const expanded = !folded.has(folder);
    const paths = Array.from(notes.keys()).filter(path => path.startsWith(folder + "/"));
    return '<div class="tree-group"><button class="folder od-row" type="button" data-folder="' + folder +
      '" aria-expanded="' + expanded + '" aria-controls="folder-' + folder + '">' +
      icon("chevron") + icon("folder") + folder + '</button><div id="folder-' + folder + '"' +
      (expanded ? "" : " hidden") + ">" + paths.map(path =>
        '<button class="tree-note od-row" type="button" data-note="' + escapeHtml(path) + '"' +
        (path === notePath ? ' aria-current="page"' : "") + ">" + icon("file") +
        "<span>" + escapeHtml(notes.get(path).title) + "</span></button>"
      ).join("") + "</div></div>";
  }).join("");
}

function paperHtml(kind) {
  const current = note();
  const editable = kind === "inline";
  const focusMode = kind === "focus";
  const body = current.blocks.map(block => {
    if (block.type === "heading") return "<h3>" + inlineHtml(block.raw, current.path) + "</h3>";
    const preset = presetSelection && block.id === "recording" && kind === "inline";
    const active = focusMode && block.id === place.id;
    const paragraph = active
      ? '<textarea data-block="' + block.id + '" class="focus-block" rows="' + (block.raw.length > 100 ? 3 : 2) +
        '" aria-label="Active Markdown paragraph" placeholder="Start writing…" spellcheck="false">' + escapeHtml(block.raw) + "</textarea>"
      : '<p data-block="' + block.id + '"' +
        (editable ? ' contenteditable="true" role="textbox" aria-multiline="true" aria-label="' +
          (block.id === "opening" ? "Opening paragraph" : block.type === "reference" ? "Linked note" : "Note paragraph") + '" spellcheck="false"' : "") +
        (focusMode ? ' class="focus-context" data-activate="' + block.id + '" tabindex="0" aria-label="Edit paragraph"' : "") +
        (!block.raw ? ' data-placeholder="Start writing…"' : "") + ">" +
        (block.raw ? inlineHtml(block.raw, current.path, preset) : focusMode ? "Start writing…" : "") + "</p>";
    return block.type === "reference"
      ? '<div class="references"><span>Linked note</span>' + paragraph + "</div>"
      : paragraph;
  }).join("");
  return '<article class="paper"><div class="paper-path od-row">' + icon("file") + "<span>" +
    escapeHtml(current.path) + "</span></div><h2>" + escapeHtml(current.title) + "</h2>" + body + "</article>";
}

function sourceHtml() {
  return '<div class="source-pane"><div id="source-label" class="pane-title od-row">' + icon("code") +
    'Markdown source</div><textarea class="source-input" aria-labelledby="source-label" spellcheck="false" autocapitalize="off"></textarea></div>';
}

function renderContent() {
  const split = layout === "B" && !sourceOnly;
  content.classList.toggle("is-split", split);
  if (split) {
    content.innerHTML = sourceHtml() + '<div class="preview-pane"><div class="pane-title od-row">' + icon("book") +
      'Live preview</div><div class="writing-scroll od-scroll">' + paperHtml("preview") + "</div></div>";
  } else if (sourceOnly) {
    content.innerHTML = sourceHtml();
  } else {
    content.innerHTML = '<div class="writing-scroll od-scroll">' + paperHtml(layout === "C" ? "focus" : "inline") + "</div>";
  }
  const raw = content.querySelector(".source-input");
  if (raw) raw.value = sourceDocument(note()).text;
  const activeParagraph = content.querySelector(".focus-block");
  if (activeParagraph) {
    activeParagraph.value = note().blocks.find(block => block.id === activeParagraph.dataset.block).raw;
  }
  if (restored) {
    const element = Array.from(content.querySelectorAll("p[data-block]")).find(item => item.dataset.block === restored.id);
    if (element) {
      const [node, offset] = domPoint(element, restored.start);
      const marker = document.createElement("span");
      marker.className = "restore-anchor";
      marker.setAttribute("aria-hidden", "true");
      marker.contentEditable = "false";
      const range = document.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      range.insertNode(marker);
    }
  }
}

function selectedRuns() {
  const block = note().blocks.find(item => item.id === place?.id);
  return inlineRuns(block?.raw || "").filter(run => place.start === place.end
    ? run.start < place.start && run.end >= place.start
    : run.start < place.end && run.end > place.start);
}

function updateTools() {
  const active = selectedRuns();
  const bold = pendingMarks?.bold ?? (active.length > 0 && active.every(run => run.bold));
  const italic = pendingMarks?.italic ?? (active.length > 0 && active.every(run => run.italic));
  workbench.querySelector('[data-command="write-mode"]').setAttribute("aria-pressed", String(!sourceOnly));
  workbench.querySelector('[data-command="source-mode"]').setAttribute("aria-pressed", String(sourceOnly));
  workbench.querySelector('[data-command="bold"]').setAttribute("aria-pressed", String(bold));
  workbench.querySelector('[data-command="italic"]').setAttribute("aria-pressed", String(italic));
  workbench.querySelector('[data-command="return"]').disabled = !history.length;
  workbench.querySelector('[data-command="follow"]').disabled = !linkAtCaret();
}

function updateStatus() {
  let text = "Editing " + note().title;
  if (restored) {
    text = "Caret restored · " + (restored.id === "opening" ? "Opening paragraph" : "Previous position");
  } else if (place.start !== place.end) {
    const prefix = place.id === "recording" || place.id === "beat" ? "Opening Beat · " : "";
    const count = place.end - place.start;
    text = prefix + count + (count === 1 ? " character selected" : " characters selected");
  } else if (notePath === voicePath && history.length) {
    text = "Linked from " + notes.get(history.at(-1).path).title;
  }
  status.classList.toggle("is-restored", Boolean(restored));
  if (status.textContent !== text) status.innerHTML = (restored ? icon("check") : "") + escapeHtml(text);
}

function keyLabel(key, title) {
  return '<span class="guide-key od-row"><kbd>' + key + "</kbd><span>" + title + "</span></span>";
}

function renderGuide() {
  const hint = text => '<span class="guide-note">' + text + "</span>";
  const missingVoice = notes.has(voicePath) ? hint("Missing links keep their label and offer lookup.")
    : '<span class="missing-guide od-row">Missing link example ' + inlineHtml("[[Rooms/Voice Archive]]", sessionPath) + "</span>";
  const guides = {
    write: keyLabel("⌘B", "Bold") + keyLabel("⌘I", "Italic") + keyLabel("@", "Link a note"),
    source: keyLabel("⌘⇧M", "Toggle Markdown source") + hint("Edits carry through to the rendered note."),
    picker: keyLabel("@", "Link a note") + keyLabel("⌘⇧K", "Quick lookup") + missingVoice,
    follow: keyLabel("⌘⇧↵", "Return to previous note") + hint("The back arrow returns to the saved writing position."),
    return: keyLabel("⌘↵", "Follow link") + hint("The green caret marks the restored writing position."),
    compare: comparing
      ? keyLabel("@", "Link a note") + keyLabel("⌘⇧K", "Quick lookup")
      : '<button type="button" class="guide-button od-row" data-command="all-layouts">' + icon("back") +
        'All layouts</button>' + keyLabel("⌘⇧M", "Toggle Markdown source")
  };
  guide.innerHTML = guides[stage];
}

function renderStageChrome() {
  document.querySelectorAll("[data-stage]").forEach(button => {
    if (button.dataset.stage === stage) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
  workbench.hidden = comparing;
  comparison.hidden = !comparing;
  renderGuide();
}

function renderEditor({ focus = false, scroll, exact = false } = {}) {
  const previousPlace = place;
  place = { ...place, ...safePlace() };
  const withoutRail = layout !== "A";
  workspace.classList.toggle("no-rail", withoutRail);
  rail.hidden = withoutRail;
  renderTree();
  document.getElementById("window-note").textContent = note().title;
  const info = arrangements[layout];
  document.getElementById("editor-mode-label").innerHTML = icon(info.icon) + info.title;
  renderContent();
  if (focus) applyPlace(exact ? previousPlace : place, exact);
  applyScroll(scroll);
  updateTools();
  updateStatus();
}

function clearFeedback() {
  restored = null;
  presetSelection = false;
  content.querySelector(".restore-anchor")?.remove();
  content.querySelector(".preset-selection")?.classList.remove("preset-selection");
}

function makeVoice() {
  if (!notes.has(voicePath)) createTypedNote(voicePath, "Voice Archive", noteTypes[1]);
}

function seedVoiceLink() {
  makeVoice();
  const session = notes.get(sessionPath);
  const hasLink = session.blocks.some(block => inlineRuns(block.raw).some(run =>
    run.target && resolveTarget(run.target, sessionPath, run.wiki) === voicePath
  ));
  if (hasLink) return;
  const first = session.blocks.find(block => block.id === "opening") || session.blocks.find(block => block.type !== "heading");
  first.raw += (first.raw ? " " : "") + "[Voice Archive](../Rooms/Voice%20Archive.md)";
  delete session.source;
}

function collapseTo(block, offset) {
  return { id: block.id, start: offset, end: offset };
}

function jump(next) {
  if (next === "compare") {
    comparing = true;
    stage = "compare";
    renderComparison();
    renderStageChrome();
    return;
  }
  if (next === "return" && notePath === voicePath && history.at(-1)?.path === sessionPath && !comparing) {
    returnToNote();
    return;
  }
  clearFeedback();
  pendingMarks = null;
  comparing = false;
  stage = next;
  layout = "A";
  sourceOnly = next === "source";
  history.length = 0;
  notePath = sessionPath;
  place = next === "write" || next === "source"
    ? { ...recordingSelection }
    : atOpening();
  if (next === "follow" || next === "return") {
    seedVoiceLink();
    place = atOpening();
    if (next === "follow") {
      history.push({ path: sessionPath, place: { ...place }, layout, sourceOnly, scroll: { writing: 0, raw: 0, rawLeft: 0, rail: 0 } });
      notePath = voicePath;
      place = safePlace();
    } else {
      restored = { ...place };
    }
  }
  presetSelection = next === "write";
  renderStageChrome();
  renderEditor({ focus: true });
  if (next === "picker") openPicker("insert", demoName(), true);
}

function setSource(next) {
  if (sourceOnly === next) return;
  const previous = bookmark();
  clearFeedback();
  pendingMarks = null;
  sourceOnly = next;
  if (stage !== "compare" && notePath === sessionPath) stage = next ? "source" : "write";
  renderStageChrome();
  renderEditor({ focus: true, scroll: previous.scroll });
}

function encodeRuns(runs) {
  const merged = [];
  for (const run of runs) {
    if (!run.text) continue;
    const last = merged.at(-1);
    if (last && !last.target && !run.target && Boolean(last.bold) === Boolean(run.bold) &&
      Boolean(last.italic) === Boolean(run.italic)) {
      last.text += run.text;
    } else if (last && run.target && last.target === run.target && Boolean(last.wiki) === Boolean(run.wiki)) {
      last.text += run.text;
    } else {
      merged.push({ ...run });
    }
  }
  return merged.map(run => {
    if (run.target) return run.wiki ? "[[" + run.target + "]]" : "[" + run.text + "](" + run.target + ")";
    const wrapper = "*".repeat(Number(Boolean(run.bold)) * 2 + Number(Boolean(run.italic)));
    return wrapper + run.text + wrapper;
  }).join("");
}

function sliceRuns(runs, start, end) {
  return runs.flatMap(run => {
    const from = Math.max(start, run.start);
    const to = Math.min(end, run.end);
    if (from >= to) return [];
    return [{ ...run, text: run.text.slice(from - run.start, to - run.start) }];
  });
}

function toggleMark(mark) {
  if (comparing || picker.open) return;
  const selection = safePlace(capturePlace());
  const block = note().blocks.find(item => item.id === selection.id);
  clearFeedback();
  const active = selectedRuns();
  const enabled = active.length > 0 && active.every(run => run[mark]);
  if (selection.start === selection.end) {
    pendingMarks = { ...pendingMarks, [mark]: !(pendingMarks?.[mark] ?? enabled) };
    applyPlace(place, true);
    updateTools();
    return;
  }
  const runs = inlineRuns(block.raw);
  const chosen = sliceRuns(runs, selection.start, selection.end);
  const changed = chosen.map(run => run.target ? run : { ...run, [mark]: !enabled });
  updateBlock(block, encodeRuns([
    ...sliceRuns(runs, 0, selection.start),
    ...changed,
    ...sliceRuns(runs, selection.end, Infinity)
  ]));
  place = selection;
  pendingMarks = null;
  renderEditor({ focus: true, scroll: scrollSnapshot() });
}

function useTypedText(text) {
  const selection = safePlace(capturePlace());
  const block = note().blocks.find(item => item.id === selection.id);
  const runs = inlineRuns(block.raw);
  const inherited = selectedRuns()[0];
  clearFeedback();
  updateBlock(block, encodeRuns([
    ...sliceRuns(runs, 0, selection.start),
    { text, bold: pendingMarks?.bold ?? inherited?.bold, italic: pendingMarks?.italic ?? inherited?.italic },
    ...sliceRuns(runs, selection.end, Infinity)
  ]));
  place = collapseTo(block, selection.start + text.length);
  renderEditor({ focus: true, scroll: scrollSnapshot() });
}

function splitParagraph() {
  const selection = safePlace(capturePlace());
  const current = note();
  const block = current.blocks.find(item => item.id === selection.id);
  const runs = inlineRuns(block.raw);
  const newBlock = { id: blockId(), type: "paragraph", raw: encodeRuns(sliceRuns(runs, selection.end, Infinity)) };
  clearFeedback();
  updateBlock(block, encodeRuns(sliceRuns(runs, 0, selection.start)));
  current.blocks.splice(current.blocks.indexOf(block) + 1, 0, newBlock);
  place = collapseTo(newBlock, 0);
  renderEditor({ focus: true, scroll: scrollSnapshot() });
}

function followNote(path, previous = bookmark()) {
  if (path === notePath) return;
  if (!notes.has(path)) {
    openPicker("lookup", baseTitle(path));
    return;
  }
  history.push(previous);
  clearFeedback();
  pendingMarks = null;
  notePath = path;
  place = safePlace({});
  folded.delete(path.split("/")[0]);
  if (stage !== "compare" && path === voicePath) stage = "follow";
  renderStageChrome();
  renderEditor({ focus: true });
}

function returnToNote() {
  if (!history.length || comparing) return;
  const previous = history.pop();
  clearFeedback();
  pendingMarks = null;
  notePath = previous.path;
  place = previous.place;
  sourceOnly = previous.sourceOnly;
  layout = previous.layout;
  restored = { ...safePlace(place) };
  if (stage !== "compare" && notePath === sessionPath) stage = "return";
  renderStageChrome();
  renderEditor({ focus: true, scroll: previous.scroll, exact: true });
}

function insertLink(path, previous) {
  const previousNote = notes.get(previous.path);
  const block = previousNote.blocks.find(item => item.id === previous.place.id) ||
    previousNote.blocks.find(item => item.type !== "heading");
  const title = notes.get(path).title;
  const runs = inlineRuns(block.raw);
  const containingLink = runs.find(run => run.target && previous.place.end > run.start && previous.place.end < run.end);
  const offset = containingLink?.end ?? previous.place.end;
  const prefix = sliceRuns(runs, 0, offset);
  const suffix = sliceRuns(runs, offset, Infinity);
  const before = prefix.length && !/\s$/.test(prefix.at(-1).text) ? " " : "";
  const after = suffix.length && !/^\s|^[.,!?;:]/.test(suffix[0].text) ? " " : "";
  const label = title.replace(/[\[\]]/g, "");
  const destination = relativeTarget(previous.path, path);
  clearFeedback();
  updateBlock(block, encodeRuns([...prefix, { text: before }, { text: label, target: destination }, { text: after }, ...suffix]));
  place = collapseTo(block, offset + before.length + label.length);
  renderGuide();
  renderEditor({ focus: true, scroll: previous.scroll });
}

const noteTypes = [
  { title: "NPC", folder: "NPCs", summary: "Role, wants, and notes", sections: [
    ["heading", "At a glance"], ["paragraph", "**Role:** "], ["paragraph", "**Wants:** "],
    ["heading", "Notes"], ["paragraph", ""],
  ] },
  { title: "Location", folder: "Rooms", summary: "First impression, features, and complications", sections: [
    ["heading", "First impression"], ["paragraph", ""], ["heading", "Features"], ["paragraph", ""],
    ["heading", "Complications"], ["paragraph", ""],
  ] },
  { title: "General note", folder: "Notes", summary: "Blank Markdown note", sections: [["paragraph", ""]] },
];

function createTypedNote(path, title, type) {
  notes.set(path, { path, title, blocks: type.sections.map(([kind, raw]) => ({ id: blockId(), type: kind, raw })) });
  folded.delete(type.folder);
}

function anchorAtSelection() {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement && content.contains(active)) {
    const field = active.getBoundingClientRect();
    const style = getComputedStyle(active);
    const mirror = document.createElement("div");
    for (const key of ["font", "padding", "border", "letterSpacing", "lineHeight", "tabSize"]) mirror.style[key] = style[key];
    Object.assign(mirror.style, {
      position: "fixed", visibility: "hidden", boxSizing: "border-box", whiteSpace: "pre-wrap",
      overflowWrap: "break-word", width: field.width + "px",
      left: field.left - active.scrollLeft + "px", top: field.top - active.scrollTop + "px",
    });
    const text = document.createElement("span");
    text.textContent = active.value.slice(active.selectionEnd) || "\u200b";
    mirror.append(active.value.slice(0, active.selectionEnd), text);
    document.body.append(mirror);
    const rect = text.getClientRects()[0];
    mirror.remove();
    if (rect) return rect;
  }
  const selection = document.getSelection();
  if (selection?.rangeCount && content.contains(selection.focusNode)) {
    const point = selection.getRangeAt(0).cloneRange();
    point.collapse(false);
    const rect = point.getBoundingClientRect();
    if (rect.height) return rect;
  }
  return (content.querySelector(".paper p[contenteditable]") || content).getBoundingClientRect();
}

function positionPicker() {
  const anchor = pickerState?.anchor;
  if (!anchor) return;
  const left = Math.max(12, Math.min(anchor.left, window.innerWidth - picker.offsetWidth - 12));
  const below = window.innerHeight - anchor.bottom - 18;
  const above = anchor.top - 18;
  const aboveCaret = picker.offsetHeight > below && above > below;
  picker.style.maxHeight = Math.max(90, Math.min(aboveCaret ? above : below, 380)) + "px";
  picker.style.left = left + "px";
  picker.style.top = (aboveCaret ? anchor.top - picker.offsetHeight - 6 : anchor.bottom + 6) + "px";
}

function demoName() {
  return notes.has(voicePath) ? "Dock Warden" : "Voice Archive";
}

function openPicker(mode, query = "", demo = false, typed = false) {
  if (picker.open || comparing) return;
  const previous = bookmark();
  const anchor = mode === "insert" ? anchorAtSelection() : null;
  pickerState = { mode, previous, demo, typed, anchor, index: -1, options: [] };
  picker.dataset.mode = mode;
  picker.style.maxHeight = "";
  document.getElementById("picker-prefix").textContent = mode === "insert" ? "@" : "";
  document.getElementById("picker-title").textContent = mode === "insert" ? "Link a note" : mode === "new" ? "Create note" : "Quick lookup";
  pickerSearch.value = query;
  updatePicker();
  if (anchor) {
    picker.show();
    positionPicker();
  } else {
    picker.showModal();
  }
  pickerSearch.setAttribute("aria-expanded", "true");
  pickerSearch.focus({ preventScroll: true });
  pickerSearch.setSelectionRange(query.length, query.length);
}

function updatePicker() {
  if (!pickerState) return;
  const query = pickerSearch.value.trim();
  const needles = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = Array.from(notes.values()).filter(item => item.path !== notePath && needles.every(term =>
    (item.title + " " + item.path).toLowerCase().includes(term)
  )).slice(0, 5);
  const exact = [...notes.values()].some(item => item.title.toLowerCase() === query.toLowerCase());
  const canCreate = pickerState.mode !== "lookup" && query && !exact && !/[\\/:*?"<>|[\]()]/.test(query);
  const create = canCreate ? noteTypes.map(type => ({
    title: query, path: type.folder + "/" + query + ".md", type,
  })) : [];
  pickerState.options = [...matches, ...create];
  pickerState.index = matches.length ? 0 : -1;
  const createHeading = "Create “" + query + "” as";
  document.getElementById("picker-label").textContent = matches.length
    ? "Matching notes"
    : create.length ? createHeading
      : query ? "No matching notes" : "Type a note name";
  pickerResults.innerHTML = pickerState.options.map((option, index) =>
    (index === matches.length && index > 0 && create.length
      ? '<p class="picker-result-label" role="presentation">' + escapeHtml(createHeading) + "</p>" : "") +
    '<div class="picker-option" id="option-' + index + '" role="option" data-option="' + index +
    '" aria-selected="false"' + (option.type ? ' aria-label="Create ' + escapeHtml(option.title) + ' as ' + escapeHtml(option.type.title) + '"' : '') + '>' + icon(option.type ? "plus" : "file") +
    '<span class="od-fill"><span class="option-title">' +
    escapeHtml(option.type?.title ?? option.title) +
    '</span>' + (option.type ? "" : '<span class="option-path">' + escapeHtml(option.path) + "</span>") + '</span>' +
    (option.type ? '<span class="option-type">' + escapeHtml(option.type.summary) + '</span>' : "") + "</div>"
  ).join("");
  demoQuery.hidden = !pickerState.demo;
  demoQuery.textContent = query.toLowerCase() === "relay" ? "Try a new name" : "Try an existing note";
  markPickerOption();
  if (picker.open) positionPicker();
}


function markPickerOption() {
  const selected = pickerState.options[pickerState.index];
  pickerResults.querySelectorAll("[data-option]").forEach((row, index) => {
    row.setAttribute("aria-selected", String(index === pickerState.index));
  });
  if (selected) pickerSearch.setAttribute("aria-activedescendant", "option-" + pickerState.index);
  else pickerSearch.removeAttribute("aria-activedescendant");
  const action = pickerState.mode === "insert" ? "Insert" : "Open";
  document.getElementById("picker-action").textContent = selected?.type
    ? pickerState.mode === "insert" ? "Create & link" : "Create & open"
    : action;
}

function closePicker() {
  const previous = pickerState;
  pickerState = null;
  picker.close();
  pickerSearch.setAttribute("aria-expanded", "false");
  pickerSearch.removeAttribute("aria-activedescendant");
  return previous;
}

function cancelPicker() {
  if (!pickerState) return;
  const draft = pickerSearch.value;
  const { previous, typed } = closePicker();
  place = previous.place;
  applyPlace(place, true);
  applyScroll(previous.scroll);
  if (typed) useTypedText("@" + draft);
  updateTools();
  updateStatus();
}

function commitPicker(index) {
  if (!pickerState) return;
  const option = pickerState.options[index];
  if (!option) return;
  const { mode, previous } = closePicker();
  if (option.type) createTypedNote(option.path, option.title, option.type);
  if (mode === "insert") insertLink(option.path, previous);
  else followNote(option.path, previous);
}

function renderComparison() {
  const session = notes.get(sessionPath);
  const rawBeat = session.blocks.find(block => block.id === "beat")?.raw || beat;
  const rawAddition = session.blocks.find(block => block.id === "recording")?.raw || addition;
  const writing = '<h4>Opening Beat</h4><p class="sample-line">' + inlineHtml(rawBeat, sessionPath, false, false) +
    '</p><p class="sample-line">' + inlineHtml(rawAddition, sessionPath, false, false) + "</p>";
  const source = '<div class="mini-source"><h4>Markdown source</h4><pre class="mini-code">' +
    escapeHtml("## Opening Beat\n\n" + rawBeat + "\n\n" + rawAddition) + "</pre></div>";
  const railSample = '<div class="mini-rail"><span>Sessions</span><span class="mini-selected">Signal at Glass Station</span><span>NPCs</span><span>Rooms</span></div>';
  const previews = {
    A: '<div class="mini-grid mini-inline">' + railSample + '<div class="mini-paper">' + writing + "</div></div>",
    B: '<div class="mini-grid mini-split">' + source + '<div class="mini-paper"><span class="mini-kind">Live preview</span>' + writing + "</div></div>",
    C: '<div class="mini-grid"><div class="mini-paper"><h4>Opening Beat</h4><p class="sample-line">' +
      inlineHtml(rawBeat, sessionPath, false, false) + '</p><span class="mini-kind">Active Markdown paragraph</span><code class="mini-active">' +
      escapeHtml(rawAddition) + '</code><div class="references"><span>Linked note</span><p class="sample-line">' +
      inlineHtml("[[NPCs/Relay Custodian]]", sessionPath, false, false) + "</p></div></div></div>"
  };
  comparison.innerHTML = '<header class="comparison-head od-row"><h2 tabindex="-1">Compare editor arrangements</h2><p>Open each layout to try the same note and shortcuts.</p></header>' +
    '<div class="arrangements">' + Object.entries(arrangements).map(([id, arrangement]) =>
      '<article class="arrangement"><header class="arrangement-head od-row"><span class="arrangement-letter">' + id +
      '</span><div class="od-field"><h3>' + arrangement.title + "</h3><p>" + arrangement.detail +
      '</p></div></header><div class="mini-window"><div class="mini-topbar"><span class="traffic od-row" aria-hidden="true"><i></i><i></i><i></i></span>' +
      '<span>Signal at Glass Station</span></div>' + previews[id] +
      '</div><button type="button" data-layout="' + id + '">Open ' + arrangement.title + icon("follow") + "</button></article>"
    ).join("") + "</div>";
}

function tryLayout(next) {
  clearFeedback();
  pendingMarks = null;
  history.length = 0;
  comparing = false;
  layout = next;
  sourceOnly = false;
  notePath = sessionPath;
  place = { ...recordingSelection };
  if (next === "C") place.start = place.end;
  renderStageChrome();
  renderEditor({ focus: true });
}

function focusParagraph(element, event) {
  const block = note().blocks.find(item => item.id === element.dataset.activate);
  if (!block) return;
  const offset = event?.type === "click" && document.caretRangeFromPoint
    ? document.caretRangeFromPoint(event.clientX, event.clientY) : null;
  const position = offset && element.contains(offset.startContainer)
    ? offsetIn(element, offset.startContainer, offset.startOffset) : 0;
  clearFeedback();
  pendingMarks = null;
  place = collapseTo(block, position);
  renderEditor({ focus: true, scroll: scrollSnapshot() });
}

function followAtPlace() {
  const previous = bookmark();
  const path = linkAtCaret();
  if (path) followNote(path, previous);
}

const commands = {
  "write-mode": () => setSource(false),
  "source-mode": () => setSource(true),
  bold: () => toggleMark("bold"),
  italic: () => toggleMark("italic"),
  insert: () => openPicker("insert"),
  lookup: () => openPicker("lookup"),
  "new-note": () => openPicker("new"),
  follow: followAtPlace,
  return: returnToNote,
  "dismiss-picker": cancelPicker,
  "all-layouts": () => {
    jump("compare");
    comparison.querySelector("h2").focus({ preventScroll: true });
  },
  "demo-query": () => {
    pickerSearch.value = pickerSearch.value.toLowerCase() === "relay" ? demoName() : "Relay";
    updatePicker();
    pickerSearch.focus();
  }
};

document.addEventListener("mousedown", event => {
  if (event.target.closest(".editor-tools button, .window-head button, .picker-option, .note-link")) {
    event.preventDefault();
  }
});

document.addEventListener("click", event => {
  const target = event.target;
  const stageButton = target.closest("[data-stage]");
  if (stageButton) {
    jump(stageButton.dataset.stage);
    return;
  }
  const command = target.closest("[data-command]");
  if (command) {
    commands[command.dataset.command]?.();
    return;
  }
  const arrangement = target.closest("[data-layout]");
  if (arrangement) {
    tryLayout(arrangement.dataset.layout);
    return;
  }
  const folder = target.closest("[data-folder]");
  if (folder) {
    const name = folder.dataset.folder;
    const open = folded.has(name);
    if (open) folded.delete(name);
    else folded.add(name);
    folder.setAttribute("aria-expanded", String(open));
    document.getElementById("folder-" + name).hidden = !open;
    return;
  }
  const noteButton = target.closest("[data-note]");
  if (noteButton) {
    followNote(noteButton.dataset.note);
    return;
  }
  const option = target.closest("[data-option]");
  if (option) {
    commitPicker(Number(option.dataset.option));
    return;
  }
  const link = target.closest("[data-link]");
  if (link) {
    event.preventDefault();
    if (!comparing) followNote(link.dataset.link);
    return;
  }
  const activate = target.closest("[data-activate]");
  if (activate) focusParagraph(activate, event);
});

document.addEventListener("keydown", event => {
  const key = event.key.toLowerCase();
  if (picker.open) {
    if (key === "escape") {
      event.preventDefault();
      cancelPicker();
    } else if (event.target === pickerSearch && (key === "arrowdown" || key === "arrowup")) {
      event.preventDefault();
      const count = pickerState.options.length;
      if (count) {
        const direction = key === "arrowdown" ? 1 : -1;
        pickerState.index = pickerState.index < 0 ? (direction > 0 ? 0 : count - 1)
          : (pickerState.index + direction + count) % count;
        markPickerOption();
        document.getElementById("option-" + pickerState.index)?.scrollIntoView({ block: "nearest" });
      }
    } else if (event.target === pickerSearch && key === "enter") {
      event.preventDefault();
      commitPicker(pickerState.index);
    }
    return;
  }
  if (comparing) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey) {
    if (key === "b" || key === "i") {
      event.preventDefault();
      toggleMark(key === "b" ? "bold" : "italic");
    } else if (key === "m" && event.shiftKey) {
      event.preventDefault();
      setSource(!sourceOnly);
    } else if (key === "k" && event.shiftKey) {
      event.preventDefault();
      openPicker("lookup");
    } else if (key === "enter") {
      event.preventDefault();
      if (event.shiftKey) returnToNote();
      else followAtPlace();
    }
    return;
  }
  if (key === "enter" && event.target.matches("[data-activate]")) {
    event.preventDefault();
    focusParagraph(event.target);
  } else if (key === "enter" && !event.shiftKey && event.target.matches("p[contenteditable]")) {
    event.preventDefault();
    splitParagraph();
  }
});

content.addEventListener("beforeinput", event => {
  if (event.inputType === "insertText" && event.data === "@" && !event.isComposing) {
    const selection = safePlace(capturePlace());
    const block = note().blocks.find(item => item.id === selection.id);
    const before = inlineRuns(block.raw).map(run => run.text).join("").slice(0, selection.start);
    if (!before || /[\s([{'“‘*_.,!?;:]$/.test(before)) {
      event.preventDefault();
      pendingMarks = null;
      openPicker("insert", "", false, true);
      return;
    }
  }
  if (pendingMarks && event.inputType === "insertText" && event.data && !event.isComposing) {
    event.preventDefault();
    useTypedText(event.data);
  }
});

content.addEventListener("paste", event => {
  if (!event.target.matches("p[contenteditable]")) return;
  const text = event.clipboardData?.getData("text/plain");
  if (text) {
    event.preventDefault();
    useTypedText(text);
  }
});

content.addEventListener("input", event => {
  const element = event.target;
  clearFeedback();
  if (element.matches(".source-input")) {
    readSource(element.value);
    const preview = content.querySelector(".preview-pane .writing-scroll");
    if (preview) preview.innerHTML = paperHtml("preview");
    document.getElementById("window-note").textContent = note().title;
  } else {
    const block = note().blocks.find(item => item.id === element.dataset.block);
    if (block) updateBlock(block, element.matches(".focus-block") ? element.value : markupFromElement(element));
  }
  capturePlace();
  updateTools();
  updateStatus();
});

document.addEventListener("selectionchange", () => {
  if (picker.open || comparing) return;
  capturePlace();
  updateTools();
  updateStatus();
});

content.addEventListener("pointerdown", () => {
  pendingMarks = null;
  if (presetSelection) {
    presetSelection = false;
    content.querySelector(".preset-selection")?.classList.remove("preset-selection");
  }
});

pickerSearch.addEventListener("input", updatePicker);
picker.addEventListener("cancel", event => {
  event.preventDefault();
  cancelPicker();
});
picker.addEventListener("click", event => {
  if (event.target === picker) cancelPicker();
});

renderStageChrome();
renderEditor();
