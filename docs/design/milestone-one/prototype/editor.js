"use strict";

const $ = (id) => document.getElementById(id);
const writing = $("writing");
const source = $("source");
const scroll = $("document-scroll");
const rail = $("rail");
const chooser = $("lookup");
const query = $("lookup-query");
const sheet = $("sheet");
const popover = $("mention");
const preview = $("preview");
const session = Object.keys(SAMPLE)[0];
const themeKey = "prep-vibe.issue-28.appearance";

const types = [
  {
    label: "NPC",
    directory: "NPCs",
    type: "npc",
    body: "## At a glance\n\n**Role:** \n**Wants:** \n\n## Notes\n\n",
  },
  {
    label: "Location",
    directory: "Rooms",
    type: "location",
    body: "## First impression\n\n\n\n## Features\n\n\n\n## Complications\n\n",
  },
  { label: "General note", directory: "Notes", type: "", body: "" },
];

const links = /\[\[([^\]\n]+)\]\]|\[([^\]\n]+)\]\(([^)\n]+)\)/g;

const inlines =
  /\[\[([^\]\n]+)\]\]|\[([^\]\n]+)\]\(([^)\n]+)\)|(\*\*|__|\*|_)([^\n]+?)\4|\x60([^\x60\n]+)\x60/g;

const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character],
  );

const fold = (value) => value.normalize("NFC").toLocaleLowerCase();
const fileTitle = (path) => path.split("/").at(-1).replace(/\.md$/i, "");
const noteTitle = (path, note) => note.raw.match(/^# (.+)$/m)?.[1] || fileTitle(path);
const noteType = (note) => note.raw.match(/^---\n(?:[^\n]*\n)*?type: (npc|location)\s*\n/m)?.[1];

const noteLabel = (note) =>
  types.find((type) => type.type === noteType(note))?.label || "General note";

const current = () => notes.get(path);
const activeEditor = () => (view === "source" ? source : writing);
const narrow = matchMedia("(max-width: 840px)");

let notes;
let path;
let campaign;
let view;
let selection;
let backStack;
let railVisible = !narrow.matches;
let mentionState;
let lookupState;
let sheetState;
let previewTimer;
let hidePreviewTimer;
let previewPath;
const folded = new Set();

function normalizedPath(target, from) {
  let decoded;

  try {
    decoded = decodeURIComponent(target);
  } catch {
    return "";
  }

  const route = from ? from.split("/").slice(0, -1) : [];

  for (const component of decoded.split("/")) {
    if (component === "..") {
      if (!route.length) return "";
      route.pop();
    } else if (component && component !== ".") route.push(component);
  }

  return route.join("/");
}

function resolveLink(wiki, destination, origin = path) {
  if (wiki) {
    const target = wiki.split("|")[0];
    const candidate = normalizedPath(target);

    if (!candidate) return [];
    const key = fold(candidate.replace(/\.md$/i, ""));

    if (candidate.includes("/")) {
      return [...notes.keys()].filter((file) => fold(file.slice(0, -3)) === key);
    }

    return [...notes.keys()].filter((file) => fold(fileTitle(file)) === key);
  }

  const relative = normalizedPath(destination, origin);

  return relative && notes.has(relative) ? [relative] : [];
}

function linkInfo(match) {
  const [, wiki, label, destination] = match;
  const [wikiTarget, alias] = wiki?.split("|") ?? [];
  const target = wikiTarget ?? destination;

  return {
    target,
    label: label || alias || wikiTarget.split("/").at(-1),
    matches: resolveLink(wiki, destination),
  };
}

function relativeLink(target) {
  const origin = path.split("/").slice(0, -1);
  const parts = target.split("/");

  while (origin.length && origin[0] === parts[0]) {
    origin.shift();
    parts.shift();
  }

  const encoded = parts.map((segment) =>
    encodeURIComponent(segment).replace(/[()]/g, (character) =>
      character === "(" ? "%28" : "%29",
    ),
  );

  return "../".repeat(origin.length) + encoded.join("/");
}

function createInline(raw, root) {
  let index = 0;

  for (const match of raw.matchAll(inlines)) {
    const [token, wiki, label, destination, mark, body, code] = match;
    root.append(raw.slice(index, match.index));
    let element;

    if (wiki || label) {
      const info = linkInfo(match);
      const visibleLabel = info.label;
      element = document.createElement("a");
      element.href = "#";
      element.dataset.link = token;
      element.textContent = visibleLabel;
      element.dataset.prefix = wiki ? token.slice(0, -visibleLabel.length - 2) : "[";
      element.dataset.suffix = wiki ? "]]" : "](" + destination + ")";

      if (info.matches.length !== 1) {
        element.className = "unresolved";
        element.setAttribute("aria-label", visibleLabel + ", unresolved link");
      }
    } else {
      element = document.createElement(
        code !== undefined ? "code" : mark.length === 2 ? "strong" : "em",
      );
      element.textContent = code ?? body;
      element.dataset.prefix = element.dataset.suffix = mark ?? "\x60";
    }

    root.append(element);
    index = match.index + token.length;
  }

  root.append(raw.slice(index));
}

function renderBlock(raw, gap) {
  const heading = raw.match(/^(#{1,6}) (.*)$/);
  const opaque = raw.startsWith("<!--") || /^---\n[\s\S]*?\n---$/.test(raw);
  const list = raw.split("\n").map((line) => line.match(/^((?:[-*+]|\d+\.) )(.*)$/));

  const tag = heading
    ? "h" + heading[1].length
    : opaque
      ? "span"
      : list.every(Boolean)
        ? /^\d/.test(raw)
          ? "ol"
          : "ul"
        : "p";

  const block = document.createElement(tag);
  block.dataset.block = "";
  block.dataset.suffix = gap;

  if (opaque) {
    block.hidden = true;
    block.contentEditable = "false";
    block.dataset.prefix = raw;
  } else if (tag === "ol" || tag === "ul") {
    list.forEach(([, marker, text], index) => {
      const item = document.createElement("li");
      item.dataset.prefix = marker;
      item.dataset.suffix = index < list.length - 1 ? "\n" : "";
      createInline(text, item);
      block.append(item);
    });
  } else {
    if (heading) block.dataset.prefix = heading[1] + " ";
    createInline(heading?.[2] ?? raw, block);
  }

  return block;
}

function renderDocument() {
  const raw = current().raw;
  const parts = raw.split(/(\n{2,})/);
  const blocks = [];

  for (let index = 0; index < parts.length; index += 2) {
    let gap = parts[index + 1] ?? "";
    blocks.push(renderBlock(parts[index], gap.length > 3 ? "\n\n" : gap));

    if (gap.length > 3) {
      gap = gap.slice(2);

      while (gap.length > 3) {
        blocks.push(renderBlock("", "\n\n"));
        gap = gap.slice(2);
      }

      blocks.push(renderBlock("", gap));
    }
  }

  writing.replaceChildren(...blocks);
}

function asMarkdown(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data;

  if (node.nodeName === "BR") return node.previousSibling || node.nextSibling ? "\n" : "";
  const { prefix = "", suffix = "" } = node.dataset ?? {};

  return prefix + Array.from(node.childNodes, asMarkdown).join("") + suffix;
}

function rawOffset(root, target, offset) {
  if (!root.contains(target)) return null;
  let length = 0;
  let node = target;

  if (node.nodeType === Node.TEXT_NODE) length = offset;
  else
    length =
      (node.dataset?.prefix?.length ?? 0) +
      Array.from(node.childNodes).slice(0, offset).map(asMarkdown).join("").length;

  while (node !== root) {
    let sibling = node.previousSibling;

    while (sibling) {
      length += asMarkdown(sibling).length;
      sibling = sibling.previousSibling;
    }

    node = node.parentNode;
    length += node.dataset?.prefix?.length ?? 0;
  }

  return length;
}

function domPoint(node, offset) {
  if (node.nodeType === Node.TEXT_NODE) return [node, Math.max(0, Math.min(node.length, offset))];
  let remaining = Math.max(0, offset - (node.dataset?.prefix?.length ?? 0));

  for (const [index, child] of Array.from(node.childNodes).entries()) {
    const length = asMarkdown(child).length;

    if (child.hidden) {
      remaining = Math.max(0, remaining - length);
      continue;
    }

    if (child.dataset?.block !== undefined && child.dataset.suffix && remaining === length) {
      remaining = 0;
      continue;
    }

    if (remaining <= length) {
      if (remaining === length && child.dataset?.suffix && child.dataset.block === undefined)
        return [node, index + 1];

      return domPoint(child, remaining);
    }

    remaining -= length;
  }

  return [node, node.childNodes.length];
}

function captureSelection() {
  if (document.activeElement === source) {
    selection =
      source.selectionDirection === "backward"
        ? { anchor: source.selectionEnd, focus: source.selectionStart }
        : { anchor: source.selectionStart, focus: source.selectionEnd };
  } else if (document.activeElement === writing) {
    const currentSelection = getSelection();
    const anchor = rawOffset(writing, currentSelection.anchorNode, currentSelection.anchorOffset);
    const focus = rawOffset(writing, currentSelection.focusNode, currentSelection.focusOffset);

    if (anchor !== null && focus !== null) selection = { anchor, focus };
  }

  return selection;
}

function applySelection() {
  activeEditor().focus({ preventScroll: true });
  const { anchor, focus } = selection;

  if (view === "source") {
    source.setSelectionRange(
      Math.min(anchor, focus),
      Math.max(anchor, focus),
      anchor > focus ? "backward" : "forward",
    );
  } else {
    getSelection().setBaseAndExtent(...domPoint(writing, anchor), ...domPoint(writing, focus));
  }
}

function bookmark() {
  return {
    path,
    view,
    selection: { ...captureSelection() },
    scrollTop: scroll.scrollTop,
    sourceTop: source.scrollTop,
    sourceLeft: source.scrollLeft,
    railTop: rail.scrollTop,
  };
}

function restore(point) {
  ({ path, view, selection } = point);
  render({ focus: true });
  scroll.scrollTop = point.scrollTop;
  source.scrollTop = point.sourceTop;
  source.scrollLeft = point.sourceLeft;
  rail.scrollTop = point.railTop;
}

function say(message) {
  $("announcement").textContent = message;
}

function activeLink() {
  if (!current()) return;
  const position = captureSelection().focus;

  return [...current().raw.matchAll(links)].find(
    (link) => position >= link.index && position <= link.index + link[0].length,
  );
}

function updateShortcuts() {
  let commands;

  if (!current()) commands = [["⌘O", "Open Folder"]];
  else if (mentionState) {
    const choice = mentionState.options[mentionState.index];
    commands = choice
      ? [
          ["↑↓", "Select"],
          ["↵", choice.type ? "Create and Link" : "Link Note"],
          ["Esc", "Dismiss"],
        ]
      : [
          ["↑↓", "Select"],
          ["Esc", "Dismiss"],
        ];
  } else {
    commands = [
      ["@", "Link Note"],
      ["⌘⇧K", "Lookup"],
      ["⌘⇧M", view === "source" ? "Formatted" : "Markdown"],
    ];
    const link = activeLink();

    if (link) {
      if (linkInfo(link).matches.length === 1) commands.unshift(["⌘↵", "Follow"]);
      commands.push(["⌘⌥↵", "Preview"]);
    }

    if (backStack.length) commands.unshift(["⌘⇧↵", "Return"]);
  }

  const strip = $("shortcuts");

  const content = commands
    .map(([key, label]) => "<span><kbd>" + key + "</kbd> " + label + "</span>")
    .join("");

  if (strip.innerHTML !== content) strip.innerHTML = content;
}

function renderRail() {
  const groups = new Map();

  for (const [file, note] of notes) {
    const group = file.split("/").slice(0, -1).join("/") || "Campaign";

    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push([file, note]);
  }

  $("tree").innerHTML = [...groups]
    .map(
      ([group, entries]) =>
        '<details data-folder="' +
        escapeHtml(group) +
        '"' +
        (folded.has(group) ? "" : " open") +
        '><summary class="folder">' +
        escapeHtml(group) +
        "</summary>" +
        entries
          .map(
            ([file, note]) =>
              '<button class="note-row" data-open="' +
              escapeHtml(file) +
              '" title="' +
              escapeHtml(file) +
              '"' +
              (path === file ? ' aria-current="page"' : "") +
              '><span class="note-icon" aria-hidden="true"></span><span>' +
              escapeHtml(noteTitle(file, note)) +
              "</span></button>",
          )
          .join("") +
        "</details>",
    )
    .join("");

  for (const group of $("tree").querySelectorAll("details"))
    group.addEventListener("toggle", () => {
      if (group.open) folded.delete(group.dataset.folder);
      else folded.add(group.dataset.folder);
    });
}

function updateRailVisibility() {
  rail.hidden = !railVisible || campaign === "closed" || campaign === "error";
  $("workspace").classList.toggle("rail-hidden", rail.hidden);
  const button = document.querySelector(".rail-toggle");
  button.setAttribute("aria-expanded", String(!rail.hidden));
  button.disabled = campaign === "closed" || campaign === "error";
}

function render({ focus = false } = {}) {
  hidePreview();
  const note = current();
  $("campaign-title").textContent =
    { sample: "The Glass Station Files", empty: "Empty Campaign" }[campaign] ?? "Prep Vibe";
  $("view-label").hidden = !note || view !== "source";
  document.querySelector('[data-command="source"]').innerHTML =
    (view === "source" ? "Show Formatted Editor" : "Show Markdown Source") + " <kbd>⌘⇧M</kbd>";
  writing.hidden = !note || view !== "formatted";
  source.hidden = !note || view !== "source";
  $("save-error").hidden = !note?.saveFailed;
  $("empty").hidden = Boolean(note);
  updateRailVisibility();
  renderRail();

  if (note) {
    if (view === "source") source.value = note.raw;
    else renderDocument();

    if (focus) applySelection();
  } else {
    const copy = {
      closed: [
        "Open a campaign folder",
        "Choose the folder containing your Markdown notes.",
        "Open Campaign Folder…",
        "folder",
      ],
      empty: ["No notes in this folder", "Create a note to start drafting.", "New Note…", "new"],
      error: [
        "Couldn’t open this campaign",
        "Prep Vibe can’t access the selected folder.",
        "Choose Folder…",
        "folder",
      ],
    }[campaign];

    $("empty-title").textContent = copy[0];
    $("empty-detail").textContent = copy[1];
    $("empty-action").textContent = copy[2];
    $("empty-action").dataset.command = copy[3];

    if (focus) $("empty-action").focus();
  }

  updateShortcuts();
}

function reset(newCampaign = "sample") {
  for (const existing of notes?.values() ?? []) clearTimeout(existing.timer);
  dismissMention();
  campaign = newCampaign;
  notes = new Map(
    newCampaign === "sample"
      ? Object.entries(SAMPLE).map(([file, raw]) => [file, { raw, disk: raw }])
      : [],
  );
  path = newCampaign === "sample" ? session : undefined;
  view = "formatted";
  selection = { anchor: 0, focus: 0 };
  backStack = [];
  folded.clear();
  scroll.scrollTop = 0;
  loadAppearance();
  render({ focus: true });
}

function openNote(target, original = current() ? bookmark() : undefined) {
  if (target === path) {
    applySelection();

    return;
  }

  dismissMention();

  if (original) backStack.push(original);
  path = target;
  view = "formatted";
  selection = { anchor: 0, focus: 0 };
  folded.delete(path.split("/").slice(0, -1).join("/"));
  render({ focus: true });
  scroll.scrollTop = 0;
}

function save(note) {
  clearTimeout(note.timer);

  if (!note.saveFailed && !note.conflict) note.disk = note.raw;
}

function scheduleSave(note) {
  clearTimeout(note.timer);
  note.timer = setTimeout(() => save(note), 460);
}

function recordEdit(raw, structural = false) {
  const note = current();

  if (note.raw === raw) return;
  const time = performance.now();

  if (structural || !note.typing || time - note.editedAt > 650) {
    (note.undo ??= []).push({ raw: note.raw, selection: { ...selection } });
  }

  note.redo = [];
  note.typing = !structural;
  note.editedAt = time;
  note.raw = raw;
  scheduleSave(note);
}

function stepEditHistory(undo) {
  const note = current();

  if (!note) return;
  const from = undo ? note.undo : note.redo;

  if (!from?.length) return;
  const to = undo ? (note.redo ??= []) : (note.undo ??= []);
  dismissMention();
  const point = bookmark();
  to.push({ raw: note.raw, selection: point.selection });
  const previous = from.pop();
  note.raw = previous.raw;
  note.typing = false;
  point.selection = previous.selection;
  scheduleSave(note);
  restore(point);
}

function replaceRange(text, start, end, keep = 0) {
  const previous = bookmark();
  recordEdit(current().raw.slice(0, start) + text + current().raw.slice(end), true);
  previous.selection = { anchor: start + (keep || text.length), focus: start + text.length - keep };
  restore(previous);
}

function selectedRange() {
  const { anchor, focus } = captureSelection();

  return [Math.min(anchor, focus), Math.max(anchor, focus)];
}

function titleMatches(term) {
  const key = fold(term.trim());
  const words = key.split(/\s+/).filter(Boolean);

  return [...notes]
    .map(([file, note]) => ({ path: file, label: noteTitle(file, note) }))
    .filter((item) => words.every((word) => fold(item.label + " " + item.path).includes(word)))
    .sort((a, b) => Number(fold(b.label) === key) - Number(fold(a.label) === key));
}

function optionsMarkup(items, prefix, selected, offset = 0) {
  return items
    .map((item, index) => {
      const position = index + offset;

      return (
        '<div class="option" id="' +
        prefix +
        "-" +
        position +
        '" role="option" aria-selected="' +
        (selected === position) +
        '" data-index="' +
        position +
        '"><strong>' +
        escapeHtml(item.label) +
        "</strong><small>" +
        escapeHtml(item.path || item.type.directory) +
        "</small></div>"
      );
    })
    .join("");
}

function editorAnchor() {
  if (view === "source") {
    const area = source.getBoundingClientRect();
    const mirror = document.createElement("div");
    const style = getComputedStyle(source);
    Object.assign(mirror.style, {
      position: "fixed",
      visibility: "hidden",
      left: area.left + "px",
      top: area.top + "px",
      whiteSpace: "pre-wrap",
      overflowWrap: "break-word",
      width: source.clientWidth + "px",
      font: style.font,
      padding: style.padding,
      tabSize: style.tabSize,
    });
    const tick = document.createElement("span");
    tick.textContent = "\u200b";
    mirror.append(source.value.slice(0, source.selectionEnd), tick);
    document.body.append(mirror);
    const point = tick.getBoundingClientRect();
    mirror.remove();

    return {
      left: point.left - source.scrollLeft,
      top: point.top - source.scrollTop,
      bottom: point.bottom - source.scrollTop,
    };
  }

  const range = getSelection().rangeCount ? getSelection().getRangeAt(0).cloneRange() : null;

  if (range) {
    range.collapse(false);
    const point = range.getBoundingClientRect();

    if (point.height) return point;
    const element = range.endContainer.parentElement?.closest("[data-block]");

    if (element) return element.getBoundingClientRect();
  }

  return writing.getBoundingClientRect();
}

function positionPopup(element, point) {
  const windowBounds = document.querySelector(".work-area").getBoundingClientRect();

  const left = Math.max(
    windowBounds.left + 8,
    Math.min(point.left, windowBounds.right - element.offsetWidth - 8),
  );

  let top = point.bottom + 5;

  if (
    top + element.offsetHeight > windowBounds.bottom - 8 &&
    point.top - element.offsetHeight > windowBounds.top
  ) {
    top = point.top - element.offsetHeight - 5;
  }

  element.style.left = left + "px";
  element.style.top =
    Math.max(windowBounds.top + 6, Math.min(top, windowBounds.bottom - element.offsetHeight - 6)) +
    "px";
}

function beginMention(start, end) {
  hidePreview();
  mentionState = { start, end, options: [], index: -1 };
  activeEditor().setAttribute("aria-controls", "mention-options");
  activeEditor().setAttribute("aria-autocomplete", "list");
  updateMention();
}

function dismissMention() {
  if (!mentionState) return;

  for (const attribute of ["aria-controls", "aria-autocomplete", "aria-activedescendant"])
    activeEditor().removeAttribute(attribute);
  mentionState = undefined;
  popover.hidden = true;
  updateShortcuts();
}

function updateMention() {
  const state = mentionState;

  const term = current()
    .raw.slice(state.start + 1, state.end)
    .trim();

  const matching = titleMatches(term).slice(0, 5);
  const exact = matching.some((item) => fold(item.label) === fold(term));

  const creation =
    term && !exact && /[^.\s]/.test(term) && !/[\\/:*?"<>|[\]()]/.test(term)
      ? types.map((type) => ({ label: type.label, title: term, type }))
      : [];

  state.options = [...matching, ...creation];
  state.index = matching.length ? 0 : -1;
  let content = optionsMarkup(matching, "mention-option", state.index);

  if (creation.length) {
    content += '<p class="group-label">Create “' + escapeHtml(term) + "” as</p>";
    content += optionsMarkup(creation, "mention-option", -1, matching.length);
  }

  $("mention-options").innerHTML = content || '<p class="no-matches">No matches</p>';
  popover.hidden = false;
  positionPopup(popover, editorAnchor());
  markOption(state, $("mention-options"), activeEditor());
}

function markOption(state, container, controller) {
  const rows = [...container.querySelectorAll(".option")];
  const selected = rows[state.index];
  rows.forEach((row) => row.setAttribute("aria-selected", String(row === selected)));

  if (selected) {
    controller.setAttribute("aria-activedescendant", selected.id);
    selected.scrollIntoView({ block: "nearest" });
  } else controller.removeAttribute("aria-activedescendant");
  updateShortcuts();
}

function createNote(type, title) {
  const file = type.directory + "/" + title + ".md";
  const existing = [...notes.keys()].find((candidate) => fold(candidate) === fold(file));

  if (existing) return { existing };

  const raw =
    (type.type ? "---\ntype: " + type.type + "\n---\n\n" : "") + "# " + title + "\n\n" + type.body;

  notes.set(file, { raw, disk: raw });

  return { file };
}

function putLink(file, state) {
  dismissMention();
  const label = noteTitle(file, notes.get(file));
  replaceRange("[" + label + "](" + relativeLink(file) + ")", state.start, state.end);
  say("Linked " + label);
}

function commitMention(choice) {
  if (!choice) return;
  const state = mentionState;

  if (!choice.type) {
    putLink(choice.path, state);

    return;
  }

  const result = createNote(choice.type, choice.title);

  if (result.existing) {
    const existing = result.existing;
    dismissMention();
    showSheet(
      "collision",
      "Name already in use",
      "<p>" + escapeHtml(existing) + " already exists.</p>",
      [
        ["rename", "Choose Another Name"],
        ["link-existing", "Link Existing"],
      ],
      { state, existing },
    );

    return;
  }

  putLink(result.file, state);
  say("Created and linked " + choice.title);
}

function openLookup(term = "") {
  if (chooser.open) return;
  dismissMention();
  hidePreview();
  lookupState = { origin: current() ? bookmark() : undefined, index: 0 };
  query.value = term;
  chooser.showModal();
  query.focus();
  updateLookup();
}

function updateLookup() {
  lookupState.options = titleMatches(query.value);
  lookupState.index = 0;
  $("lookup-results").innerHTML =
    optionsMarkup(lookupState.options, "lookup-option", 0) ||
    '<p class="no-matches">No matches</p>';
  markOption(lookupState, $("lookup-results"), query);
}

function closeLookup(choice) {
  const origin = lookupState.origin;
  lookupState = undefined;
  chooser.close();

  if (choice) openNote(choice.path, origin);
  else if (origin) restore(origin);
}

function hidePreview() {
  clearTimeout(previewTimer);
  clearTimeout(hidePreviewTimer);
  preview.hidden = true;
  previewPath = undefined;
}

function sectionExcerpt(raw, heading) {
  const lines = raw.split("\n");
  const index = lines.findIndex((line) => line.toLowerCase() === "## " + heading);

  if (index < 0) return "";
  const end = lines.findIndex((line, at) => at > index && line.startsWith('#'));

  return lines
    .slice(index + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim()
    .replace(/\*\*/g, "");
}

function showPreview(link, point) {
  if (!link || mentionState || chooser.open || sheet.open) return;
  const info = linkInfo(link);
  const note = info.matches.length === 1 && notes.get(info.matches[0]);

  if (note) {
    previewPath = info.matches[0];

    const excerpt =
      (noteType(note) === "npc"
        ? sectionExcerpt(note.raw, "at a glance")
        : noteType(note) === "location"
          ? sectionExcerpt(note.raw, "first impression")
          : "") ||
      note.raw
        .replace(/^---\n[\s\S]*?\n---\n*/m, "")
        .replace(/^#+ .+\n*/gm, "")
        .trim();

    preview.innerHTML =
      "<h2>" +
      escapeHtml(noteTitle(previewPath, note)) +
      '</h2><div class="preview-type">' +
      noteLabel(note) +
      "</div>" +
      (excerpt ? '<p class="preview-excerpt">' + escapeHtml(excerpt) + "</p>" : "");
  } else {
    previewPath = info.target;
    preview.innerHTML =
      "<h2>" +
      escapeHtml(info.label) +
      "</h2><p>" +
      (info.matches.length
        ? "More than one note matches this link."
        : "This note couldn’t be found.") +
      "</p>" +
      (info.matches.length
        ? '<p class="preview-excerpt">' + escapeHtml(info.matches.join("\n")) + "</p>"
        : "") +
      '<button data-command="repair">Find Note…</button>';
  }

  preview.hidden = false;
  positionPopup(preview, point);
}

function follow() {
  const link = activeLink();

  if (!link) return;
  const info = linkInfo(link);

  if (info.matches.length === 1) openNote(info.matches[0]);
  else showPreview(link, editorAnchor());
}

function undoNavigation() {
  if (!backStack.length) return;
  dismissMention();
  restore(backStack.pop());
  say("Returned to draft");
}

function setView() {
  if (!current()) return;
  dismissMention();
  const past = bookmark();
  view = view === "source" ? "formatted" : "source";
  render({ focus: true });

  if (view === "formatted") scroll.scrollTop = past.scrollTop;
  else source.scrollTop = past.sourceTop;
  const point = editorAnchor();
  const bounds = scroll.getBoundingClientRect();

  if (point.top < bounds.top || point.bottom > bounds.bottom) {
    if (view === "formatted") scroll.scrollTop += point.top - bounds.top - 52;
    else source.scrollTop += point.top - bounds.top - 52;
  }
}

function showSheet(kind, title, body, actions, extra = {}) {
  hidePreview();
  sheetState = { kind, point: current() ? bookmark() : undefined, ...extra };
  sheet.classList.toggle("document-sheet", kind === "conflict");
  $("sheet-content").innerHTML =
    '<h2 id="sheet-title" tabindex="-1">' +
    title +
    "</h2>" +
    body +
    '<div class="sheet-actions">' +
    actions
      .map(
        ([value, label, primary]) =>
          '<button data-sheet="' +
          value +
          '"' +
          (primary ? ' class="primary"' : "") +
          ">" +
          label +
          "</button>",
      )
      .join("") +
    "</div>";
  sheet.showModal();
  $("sheet-title").focus();
}

function closeSheet({ restoreFocus = true } = {}) {
  const { point } = sheetState;
  sheetState = undefined;
  sheet.close();

  if (restoreFocus && point) restore(point);
}

function openFolder() {
  showSheet(
    "folder",
    "Open Campaign Folder",
    "<p>Choose the synthetic campaign folder for this review.</p>" +
      '<div class="version-pair"><div><strong>The Glass Station Files</strong>Sessions · NPCs · Rooms · Notes</div></div>',
    [
      ["cancel", "Cancel"],
      ["open-sample", "Open", true],
    ],
  );
}

function showNewNote() {
  showSheet(
    "new",
    "New Note",
    '<label for="new-name">Title</label><input id="new-name" autocomplete="off">' +
      '<label class="setting">Type<select id="new-type">' +
      types
        .map((type, index) => '<option value="' + index + '">' + type.label + "</option>")
        .join("") +
      "</select></label>",
    [
      ["cancel", "Cancel"],
      ["create", "Create", true],
    ],
  );
  $("new-name").focus();
}

function simulateExternal() {
  if (!current()) return;
  dismissMention();
  const note = current();

  if (note.raw === note.disk) {
    note.raw += "\n\nPrep Vibe draft: Ask the crew who last heard the signal.";
    render({ focus: true });
  }

  clearTimeout(note.timer);

  const external =
    note.disk + "\n\nExternal draft: Verify the timestamp before following the signal.";

  note.conflict = { external, local: note.raw };
  showSheet(
    "conflict",
    "This note changed outside Prep Vibe",
    "<p>" +
      escapeHtml(path) +
      '</p><div class="version-pair"><div><strong>External change</strong>' +
      escapeHtml(changedExcerpt(note.disk, external)) +
      "</div><div><strong>Prep Vibe change</strong>" +
      escapeHtml(changedExcerpt(note.disk, note.raw)) +
      "</div></div>",
    [
      ["keep-external", "Keep External Change"],
      ["keep-local", "Keep Prep Vibe Change"],
    ],
  );
}

function changedExcerpt(base, revision) {
  const before = base.split("\n");
  const after = revision.split("\n");
  let first = 0;

  while (first < before.length && first < after.length && before[first] === after[first])
    first += 1;
  let end = after.length;
  let beforeEnd = before.length;

  while (end > first && beforeEnd > first && after[end - 1] === before[beforeEnd - 1]) {
    end -= 1;
    beforeEnd -= 1;
  }

  return after.slice(first, end).join("\n").trim() || "This version removes text.";
}

function appearance() {
  if (campaign !== "sample" && campaign !== "empty") return;

  const selections = [
    [
      "theme",
      "Theme",
      [
        ["dark", "Deep Space"],
        ["day", "Daylight"],
      ],
    ],
    [
      "accent",
      "Accent",
      [
        ["ice", "Ice blue"],
        ["amber", "Amber"],
        ["violet", "Violet"],
      ],
    ],
    [
      "type",
      "Prose typeface",
      [
        ["serif", "Charter"],
        ["sans", "System sans"],
      ],
    ],
    [
      "size",
      "Prose size",
      [
        ["regular", "18 pt"],
        ["large", "21 pt"],
      ],
    ],
  ];

  const fields = selections
    .map(
      ([key, label, options]) =>
        '<div class="setting"><label for="appearance-' +
        key +
        '">' +
        label +
        '</label><select id="appearance-' +
        key +
        '" data-appearance="' +
        key +
        '">' +
        options
          .map(
            ([value, text]) =>
              '<option value="' +
              value +
              '"' +
              (document.documentElement.dataset[key] === value ? " selected" : "") +
              ">" +
              text +
              "</option>",
          )
          .join("") +
        "</select></div>",
    )
    .join("");

  showSheet(
    "appearance",
    "Campaign Appearance",
    "<p>" + $("campaign-title").textContent + "</p>" + fields,
    [
      ["cancel", "Cancel"],
      ["apply-appearance", "Apply", true],
    ],
  );
}

function applyAppearance(settings) {
  const values = {
    theme: ["dark", "day"],
    accent: ["ice", "amber", "violet"],
    type: ["serif", "sans"],
    size: ["regular", "large"],
  };

  for (const [key, choices] of Object.entries(values)) {
    document.documentElement.dataset[key] = choices.includes(settings[key])
      ? settings[key]
      : choices[0];
  }
}

function loadAppearance() {
  try {
    applyAppearance(JSON.parse(localStorage.getItem(themeKey + "." + campaign) || "{}"));
  } catch {
    applyAppearance({});
  }
}

function chooseSheet(action) {
  const state = sheetState;

  if (action === "open-sample") {
    closeSheet({ restoreFocus: false });

    if (campaign === "sample") render({ focus: true });
    else reset();
  } else if (action === "rename") {
    closeSheet();
    beginMention(state.state.start, state.state.end);
  } else if (action === "link-existing") {
    closeSheet();
    putLink(state.existing, state.state);
  } else if (action === "keep-external" || action === "keep-local") {
    const note = current();
    note.raw = note.disk =
      action === "keep-external" ? note.conflict.external : note.conflict.local;
    note.conflict = undefined;
    note.saveFailed = false;
    state.point.selection.anchor = Math.min(state.point.selection.anchor, note.raw.length);
    state.point.selection.focus = Math.min(state.point.selection.focus, note.raw.length);
    closeSheet();
    say("Saved chosen version");
  } else if (action === "apply-appearance") {
    const next = Object.fromEntries(
      [...sheet.querySelectorAll("[data-appearance]")].map((input) => [
        input.dataset.appearance,
        input.value,
      ]),
    );

    applyAppearance(next);

    try {
      localStorage.setItem(themeKey + "." + campaign, JSON.stringify(next));
    } catch {
      say("Appearance applied for this preview");
    }

    closeSheet();
  } else if (action === "create") {
    const title = $("new-name").value.trim();

    if (!title || /[\\/:*?"<>|[\]()]/.test(title)) {
      $("new-name").setCustomValidity("Enter a note title without path characters.");
      $("new-name").reportValidity();

      return;
    }

    const result = createNote(types[Number($("new-type").value)], title);

    if (result.existing) {
      $("new-name").setCustomValidity("A note already exists at " + result.existing + ".");
      $("new-name").reportValidity();

      return;
    }

    closeSheet({ restoreFocus: false });
    openNote(result.file);
  } else closeSheet();
}

function format(marker) {
  if (!current()) return;
  dismissMention();
  const [start, end] = selectedRange();
  replaceRange(marker + current().raw.slice(start, end) + marker, start, end, marker.length);
}

const commands = {
  folder: openFolder,
  new: showNewNote,
  rail() {
    railVisible = !railVisible;
    updateRailVisibility();
  },
  source: setView,
  undo: () => stepEditHistory(true),
  redo: () => stepEditHistory(false),
  mention() {
    if (!current()) return;
    const [start, end] = selectedRange();
    replaceRange("@", start, end);
    beginMention(start, start + 1);
  },
  bold: () => format("**"),
  italic: () => format("*"),
  lookup: () => openLookup(),
  preview: () => showPreview(activeLink(), editorAnchor()),
  follow,
  back: undoNavigation,
  repair: () => openLookup(previewPath ? fileTitle(previewPath) : ""),
  appearance,
  reset: () => reset(),
  empty: () => reset("empty"),
  "folder-error": () => reset("error"),
  "save-error"() {
    if (!current()) return;
    current().saveFailed = true;
    $("save-error").hidden = false;
    say("Couldn’t save changes. Your draft is still here.");
    applySelection();
  },
  retry() {
    if (!current()) return;
    current().saveFailed = false;
    save(current());
    $("save-error").hidden = true;
    say("Changes saved");
    applySelection();
  },
  external: simulateExternal,
};

function moveOption(state, direction, container, controller) {
  if (!state.options.length) return;
  const count = state.options.length;
  state.index =
    state.index === -1
      ? direction > 0
        ? 0
        : count - 1
      : (state.index + direction + count) % count;
  markOption(state, container, controller);
}

document.addEventListener("click", (event) => {
  const action = event.target.closest("[data-command]");

  for (const menu of document.querySelectorAll(".menu-bar details[open]")) {
    if (!menu.contains(event.target) || action) menu.open = false;
  }

  if (action) commands[action.dataset.command]?.();
  const file = event.target.closest("[data-open]");

  if (file) {
    openNote(file.dataset.open);

    if (narrow.matches) {
      railVisible = false;
      updateRailVisibility();
    }
  }

  const link = event.target.closest("a[data-link]");

  if (link) {
    event.preventDefault();
    const match = [...link.dataset.link.matchAll(links)][0];
    const info = linkInfo(match);

    if (info.matches.length === 1) openNote(info.matches[0]);
    else showPreview(match, link.getBoundingClientRect());
  }

  const choice = event.target.closest("[data-index]");

  if (choice && popover.contains(choice))
    commitMention(mentionState.options[Number(choice.dataset.index)]);

  if (choice && chooser.contains(choice))
    closeLookup(lookupState.options[Number(choice.dataset.index)]);
  const decision = event.target.closest("[data-sheet]");

  if (decision) chooseSheet(decision.dataset.sheet);
});

document.addEventListener("pointerdown", (event) => {
  captureSelection();

  if (popover.contains(event.target)) event.preventDefault();
  else if (mentionState && !activeEditor().contains(event.target)) dismissMention();
});

writing.addEventListener("pointerover", (event) => {
  const link = event.target.closest("a[data-link]");

  if (!link || link.contains(event.relatedTarget) || mentionState) return;
  clearTimeout(previewTimer);
  clearTimeout(hidePreviewTimer);
  previewTimer = setTimeout(
    () => showPreview([...link.dataset.link.matchAll(links)][0], link.getBoundingClientRect()),
    250,
  );
});

writing.addEventListener("pointerout", (event) => {
  const link = event.target.closest("a[data-link]");

  if (!link || link.contains(event.relatedTarget)) return;
  clearTimeout(previewTimer);
  hidePreviewTimer = setTimeout(hidePreview, 140);
});

preview.addEventListener("pointerenter", () => clearTimeout(hidePreviewTimer));

preview.addEventListener("pointerleave", hidePreview);

function updateEdit(event) {
  recordEdit(view === "source" ? source.value : asMarkdown(writing));
  const { anchor, focus } = captureSelection();

  if (event.isComposing) return;

  if (anchor !== focus) dismissMention();
  else if (
    mentionState &&
    current().raw[mentionState.start] === "@" &&
    focus > mentionState.start
  ) {
    mentionState.end = focus;

    if (
      current()
        .raw.slice(mentionState.start + 1, focus)
        .includes("\n")
    )
      dismissMention();
    else updateMention();
  } else if (
    event.data === "@" &&
    current().raw[focus - 1] === "@" &&
    (focus === 1 || /[\s(.,!?;:]/.test(current().raw[focus - 2]))
  ) {
    beginMention(focus - 1, focus);
  } else dismissMention();
  updateShortcuts();
}

for (const element of [writing, source]) element.addEventListener("input", updateEdit);

writing.addEventListener("paste", (event) => {
  event.preventDefault();
  dismissMention();
  replaceRange(event.clipboardData.getData("text/plain"), ...selectedRange());
});

document.addEventListener("selectionchange", () => {
  if (!current() || ![writing, source].includes(document.activeElement)) return;
  captureSelection();

  if (
    mentionState &&
    (selection.anchor !== selection.focus || selection.focus !== mentionState.end)
  )
    dismissMention();
  updateShortcuts();
});

document.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  const key = event.key.toLowerCase();
  const editorHasFocus = document.activeElement === activeEditor();

  if (sheet.open) {
    if (key === "enter" && event.target.id === "new-name") {
      event.preventDefault();
      chooseSheet("create");
    }

    return;
  }

  if (chooser.open) {
    if (key === "escape") {
      event.preventDefault();
      closeLookup();
    } else if (key === "enter") {
      event.preventDefault();

      if (lookupState.options.length) closeLookup(lookupState.options[lookupState.index]);
    } else if (key === "arrowup" || key === "arrowdown") {
      event.preventDefault();
      moveOption(lookupState, key === "arrowdown" ? 1 : -1, $("lookup-results"), query);
    }

    return;
  }

  if (event.metaKey || event.ctrlKey) {
    const shortcut = (event.altKey ? "alt+" : "") + (event.shiftKey ? "shift+" : "") + key;

    const command = {
      "shift+k": "lookup",
      "shift+m": "source",
      enter: "follow",
      "shift+enter": "back",
      "alt+enter": "preview",
      o: "folder",
      b: "bold",
      i: "italic",
      s: "retry",
      z: "undo",
      "shift+z": "redo",
    }[shortcut];

    if (command) {
      event.preventDefault();
      commands[command]();
    }

    return;
  }

  if (mentionState && editorHasFocus) {
    if (key === "escape") {
      event.preventDefault();
      dismissMention();

      return;
    }

    if (key === "arrowup" || key === "arrowdown") {
      event.preventDefault();
      moveOption(mentionState, key === "arrowdown" ? 1 : -1, $("mention-options"), activeEditor());

      return;
    }

    if (key === "enter" && mentionState.options[mentionState.index]) {
      event.preventDefault();
      commitMention(mentionState.options[mentionState.index]);

      return;
    }

    if (["tab", "arrowleft", "arrowright", "enter"].includes(key)) dismissMention();
  }

  if (key === "escape" && !preview.hidden) {
    hidePreview();

    return;
  }

  if (editorHasFocus && view === "formatted" && key === "enter") {
    event.preventDefault();
    replaceRange(event.shiftKey ? "\n" : "\n\n", ...selectedRange());
  }
});

query.addEventListener("input", updateLookup);

chooser.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeLookup();
});

sheet.addEventListener("cancel", (event) => {
  event.preventDefault();

  if (sheetState.kind !== "conflict") closeSheet();
});

sheet.addEventListener("input", (event) => {
  if (event.target.id === "new-name") event.target.setCustomValidity("");
});

for (const element of [scroll, source])
  element.addEventListener("scroll", () => {
    if (mentionState) positionPopup(popover, editorAnchor());

    if (!preview.hidden) hidePreview();
  });

narrow.addEventListener("change", (event) => {
  railVisible = !event.matches;
  updateRailVisibility();
});

reset(new URLSearchParams(location.search).has("welcome") ? "closed" : "sample");
