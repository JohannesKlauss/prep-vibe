/* Review navigation and the scoped keyboard model for the macOS editor design. */
(() => {
  const design = window.PrepVibeDesign;
  const editor = window.PrepVibeEditor;
  const { escape: html, path, displayPath } = editor;
  const board = document.querySelector(".board");
  const app = document.getElementById("artboard");
  const variants = document.getElementById("variants");
  const el = (id) => document.getElementById(id);

  const icon = (name) =>
    '<span class="od-icon mac-icon icon-' + name + '" aria-hidden="true"></span>';

  const position = (start = 0, end = start, direction = "forward") => ({ start, end, direction });

  const button = (label, action, style = "standard-button", attributes = "") =>
    '<button type="button" class="' +
    style +
    '" data-action="' +
    action +
    '" ' +
    attributes +
    ">" +
    html(label) +
    "</button>";

  const titleOfType = { Session: "file", NPC: "person", Location: "room", General: "file" };

  let screen = "writing";
  let state;
  let overlay = null;
  let saveTimer;
  let selectionMirror = null;
  let retainedBrowserSelection = false;

  function note() {
    return state.notes[state.note];
  }

  function text() {
    return note()?.text || "";
  }

  function editable() {
    return state.folder === "open" && Boolean(note());
  }

  function editorElement() {
    return el(state.mode === "source" ? "source-input" : "formatted-editor");
  }

  function suffixIn(raw, phrase) {
    const start = raw.indexOf(phrase);

    return start < 0 ? raw.length : start + phrase.length;
  }

  function seed(preset) {
    clearTimeout(saveTimer);

    const notes = Object.fromEntries(
      Object.entries(design.notes).map(([id, value]) => [id, { ...value }]),
    );

    const activeNote = preset.note || "session";
    const format = preset.mode || "formatted";

    if (preset.voice) notes.voice = makeNote(design.voice.title, design.voice.type);

    if (preset.extra) {
      const copyPath =
        preset.extra === "wiki" ? "Notes/Relay Custodian.md" : "NPCs/relay custodian.md";

      notes["custodian-copy"] = {
        ...notes.custodian,
        folder: copyPath.split("/")[0],
        path: copyPath,
      };
    }

    const selected = notes[activeNote];
    let caret = suffixIn(selected.text, design.draft);

    if (preset.typed) {
      selected.text =
        selected.text.slice(0, caret) + " @" + preset.typed + selected.text.slice(caret);
      caret += 2 + preset.typed.length;
    }

    if (preset.linked) {
      const link = editor.rawLink(selected, notes.voice);
      selected.text = selected.text.slice(0, caret) + " " + link + selected.text.slice(caret);
      caret += link.length + 1;
    }

    if (preset.extraLink) {
      selected.text =
        selected.text.slice(0, caret) + " " + preset.extraLink + selected.text.slice(caret);
      caret += 1 + preset.extraLink.length;
    }

    const npc = editor.links(selected.text).find((link) => link.raw === design.npcLink);
    let span = position(caret);

    if (preset.selection === "draft") span = position(caret - design.draft.length, caret);

    if (preset.selection === "npc") span = position(npc.start + npc.leading + 5);

    if (preset.selection === "npc-selection")
      span = position(npc.start + npc.leading, npc.start + npc.leading + npc.label.length);
    state = {
      notes,
      note: activeNote,
      mode: format,
      selection: span,
      scroll: preset.scroll || 0,
      rail: preset.rail,
      railQuery: "",
      folder: preset.folder || "open",
      save: preset.save || "",
      appearance: { tone: preset.tone || "dark", accent: "violet", font: "charter", size: "18" },
      visits: [],
      collapsed: new Set(),
      conflictLine: selected.text.split("\n").findIndex((line) => line.includes(design.draft)),
    };

    if (preset.followed) {
      const link = editor.links(notes.session.text).find((item) => item.raw === design.npcLink);
      state.visits.push({
        note: "session",
        mode: "formatted",
        selection: position(
          link.start + link.leading,
          link.start + link.leading + link.label.length,
        ),
        scroll: 148,
        rail: app.offsetWidth >= 840,
        focus: "editor",
      });
    }

    overlay = preset.overlay
      ? {
          type: preset.overlay,
          active: preset.active || 0,
          query: preset.query || "",
          raw: preset.preview,
          snapshot: snapshot(),
          simulated: true,
        }
      : null;

    if (overlay?.type === "picker" || overlay?.type === "duplicate") {
      Object.assign(overlay, {
        query: preset.typed,
        start: caret - preset.typed.length - 1,
        end: caret,
      });
    }

    if (overlay?.type === "duplicate")
      Object.assign(overlay, { duplicate: "voice", noteType: "Location" });

    if (overlay?.type === "appearance") overlay.prior = { ...state.appearance };
    selectionMirror = null;
    retainedBrowserSelection = false;
  }

  function snapshot() {
    return {
      note: state.note,
      mode: state.mode,
      selection: { ...state.selection },
      scroll: state.scroll,
      rail: state.rail ?? app.offsetWidth >= 840,
      focus: "editor",
    };
  }

  function currentLink() {
    const { start, end } = state.selection;

    return editor
      .links(text())
      .find((link) => start >= link.start && start <= link.end && end <= link.end);
  }

  function shortcutHTML() {
    let commands = [];

    if (!editable()) {
      if (!overlay) commands = [["⌘O", "Open Campaign Folder"]];

      if (overlay?.type === "folder") commands = [["Esc", "Cancel"]];
    } else if (overlay?.type === "picker") {
      const option = pickerOptions()[overlay.active];

      if (option)
        commands = [
          ["↑↓", "Select"],
          ["↵", option.kind === "existing" ? "Link" : "Create and Link"],
        ];
      commands.push(["Esc", "Dismiss"]);
    } else if (overlay?.type === "lookup") {
      if (findNotes(overlay.query).length)
        commands = [
          ["↑↓", "Select"],
          ["↵", "Open"],
        ];
      commands.push(["Esc", "Cancel"]);
    } else if (overlay?.type === "preview") {
      const link = linkForOverlay();

      if (link && editor.resolve(link, note(), state.notes).length === 1)
        commands.push(["⌘↵", "Follow"]);
      commands.push(["Esc", "Dismiss"]);
    } else if (overlay) {
      commands = [["Esc", ["menu", "context"].includes(overlay.type) ? "Dismiss" : "Cancel"]];
    } else {
      const link = currentLink();

      if (link && editor.resolve(link, note(), state.notes).length === 1)
        commands.push(["⌘↵", "Follow"]);

      if (state.visits.length) commands.push(["⌘⇧↵", "Return"]);
      commands.push(
        ["⌘⇧K", "Find Note"],
        ["⌘⇧M", state.mode === "source" ? "Formatted View" : "Markdown Source"],
      );

      if (state.railQuery && document.activeElement?.id === "rail-query") {
        if (el("rail-results")?.querySelector(".rail-group[open] [data-note]"))
          commands.push(["↵", "Open"]);
        commands.push(["Esc", "Clear Search"]);
      } else if (state.width < 840 && state.rail) commands.push(["Esc", "Hide Notes"]);
    }

    return commands
      .map(([key, label]) => "<span><kbd>" + html(key) + "</kbd>" + html(label) + "</span>")
      .join("");
  }

  function updateFooter() {
    const strip = el("shortcut-strip");

    if (strip) strip.innerHTML = shortcutHTML();
  }

  function railResults() {
    const filtering = Boolean(state.railQuery.trim());
    const matches = findNotes(state.railQuery);

    if (filtering && !matches.length)
      return '<p class="rail-empty" role="status">No matching notes</p>';

    return design.groups
      .map((group) => {
        const rows = matches
          .filter(([, record]) => record.folder === group)
          .map(
            ([id, record]) =>
              '<button type="button" class="rail-row" title="' +
              html(path(record)) +
              '" data-note="' +
              html(id) +
              '" aria-current="' +
              (state.note === id) +
              '"><span class="od-truncate">' +
              html(record.title) +
              "</span></button>",
          )
          .join("");

        if (filtering && !rows) return "";

        return (
          '<details class="rail-group" data-group="' +
          group +
          '"' +
          (filtering || !state.collapsed.has(group) ? " open" : "") +
          "><summary>" +
          icon("chevron") +
          group +
          "</summary>" +
          rows +
          "</details>"
        );
      })
      .join("");
  }

  function notesRail() {
    return (
      '<aside class="notes-rail" id="notes-rail" aria-label="Campaign notes"' +
      (state.rail ? "" : " hidden") +
      ">" +
      '<div class="rail-search">' +
      icon("search") +
      '<input type="search" id="rail-query" aria-label="Search campaign notes" ' +
      'aria-controls="rail-results" placeholder="Search notes…" autocomplete="off" spellcheck="false" value="' +
      html(state.railQuery) +
      '"></div><div id="rail-results">' +
      railResults() +
      "</div></aside>"
    );
  }

  function filterRail(value) {
    const results = el("rail-results");

    if (!state.railQuery.trim() && value.trim()) {
      state.collapsed = new Set(
        [...results.querySelectorAll("details:not([open])")].map((group) => group.dataset.group),
      );
    }

    state.railQuery = value;
    results.innerHTML = railResults();
    updateFooter();
  }

  function entryHTML() {
    const information = {
      closed: [
        "folder",
        "Open a campaign folder",
        "Choose the local folder that holds your Markdown notes.",
      ],
      empty: [
        "folder",
        "This campaign folder is empty",
        "Create a Markdown note to start drafting in The Glass Station Files.",
      ],
      error: [
        "warning",
        "Couldn’t open the campaign folder",
        "Prep Vibe lost access to The Glass Station Files. Retry access or choose the folder again.",
      ],
    };

    const [image, heading, detail] = information[state.folder];

    const actions =
      state.folder === "error"
        ? button("Choose Folder…", "folder-open") +
          button("Retry Access", "folder-retry", "primary-button")
        : state.folder === "empty"
          ? button("Create First Note", "folder-first", "primary-button")
          : button("Open Folder…", "folder-open", "primary-button");

    return (
      '<section class="workspace-entry' +
      (state.folder === "error" ? " error-entry" : "") +
      '">' +
      icon(image) +
      "<h1>" +
      heading +
      "</h1><p>" +
      detail +
      '</p><div class="entry-actions">' +
      actions +
      "</div></section>"
    );
  }

  function documentHTML() {
    const content =
      state.mode === "source"
        ? '<div class="source-wrap"><pre class="source-paint" id="source-paint" aria-hidden="true">' +
          editor.sourcePaint(text(), state.selection) +
          '</pre><textarea id="source-input" class="source-input" aria-label="Markdown source" spellcheck="false">' +
          html(text()) +
          "</textarea></div>"
        : '<article class="document" contenteditable="true" role="textbox" aria-label="Formatted campaign note" aria-multiline="true" id="formatted-editor" spellcheck="false">' +
          editor.formatted(text(), note(), state.notes, state.selection) +
          "</article>";

    return (
      '<div class="editor-scroll" id="editor-scroll"><div class="document-wrap">' +
      content +
      "</div></div>"
    );
  }

  function saveIndicatorHTML() {
    if (!editable()) return "";

    if (state.save === "pending") return icon("progress") + "<span>Saving…</span>";

    if (state.save === "saved") return icon("check") + "<span>Saved</span>";

    return "";
  }

  function saveIssueHTML() {
    const issue = {
      failed: [
        "warning",
        "Couldn’t save changes",
        "The folder is temporarily unavailable. Your draft is still here.",
        "Retry",
        "save-retry",
      ],
      conflict: [
        "warning",
        "External change detected",
        "This note changed on disk while you were editing.",
        "Compare",
        "conflict",
      ],
    }[state.save];

    if (!issue || !editable()) return "";
    const [image, title, detail, actionLabel, action] = issue;

    return (
      '<div class="save-status ' +
      state.save +
      '" role="status">' +
      icon(image) +
      "<div><strong>" +
      title +
      "</strong><p>" +
      detail +
      "</p></div>" +
      button(actionLabel, action) +
      "</div>"
    );
  }

  function appearanceClass() {
    app.classList.toggle("daylight", state.appearance.tone === "daylight");
    app.classList.toggle("accent-amber", state.appearance.accent === "amber");
    app.classList.toggle("prose-sans", state.appearance.font === "sans");
    app.classList.toggle("prose-large", state.appearance.size === "21");
  }

  function renderApp(focus = "") {
    updateWindowLayout();
    appearanceClass();
    const campaign = state.folder === "closed" ? "Prep Vibe" : "The Glass Station Files";
    const notePath = editable() ? " / " + displayPath(note()) : "";
    const caption = notePath ? '<span class="document-path">' + html(notePath) + "</span>" : "";

    const sourceMode =
      notePath && state.mode === "source" ? '<span class="source-mode">Markdown source</span>' : "";

    app.innerHTML =
      '<div class="titlebar-controls"><div class="traffic" aria-label="Window controls"><i></i><i></i><i></i></div>' +
      (editable()
        ? '<button type="button" class="icon-button" data-action="rail" aria-controls="notes-rail" aria-expanded="' +
          state.rail +
          '" aria-label="' +
          (state.rail ? "Hide Campaign Notes" : "Show Campaign Notes") +
          '">' +
          icon("sidebar") +
          "</button>"
        : "") +
      "</div>" +
      (editable() ? notesRail() : "") +
      '<header class="titlebar"><div class="window-heading od-truncate" title="' +
      html(campaign + notePath) +
      '"><span class="window-title">' +
      html(campaign) +
      "</span>" +
      caption +
      '</div><div class="titlebar-end od-row">' +
      sourceMode +
      '<div class="save-indicator" id="save-indicator" role="status" aria-atomic="true">' +
      saveIndicatorHTML() +
      "</div>" +
      '</div></header><div class="workspace">' +
      (editable()
        ? documentHTML() +
          '<div class="rail-dismiss" id="rail-dismiss" data-action="rail"' +
          (state.width < 840 && state.rail ? "" : " hidden") +
          "></div>"
        : entryHTML()) +
      '<footer class="window-hud"><div id="save-region">' +
      saveIssueHTML() +
      "</div>" +
      '<div class="shortcut-strip" id="shortcut-strip" role="group" aria-label="Active keyboard shortcuts">' +
      shortcutHTML() +
      "</div></footer></div>" +
      '<button type="button" class="icon-button settings-trigger" id="settings-menu-trigger" data-action="settings-menu"' +
      ' aria-label="Settings" title="Settings" aria-haspopup="menu" aria-expanded="false">' +
      icon("cog") +
      "</button>" +
      '<div id="app-overlays"></div>';
    const scroll = el("editor-scroll");

    if (scroll) scroll.scrollTop = state.scroll;

    if (editorElement() && state.mode === "source") {
      const { start, end, direction } = state.selection;
      editorElement().setSelectionRange(start, end, direction);
    }

    if (focus === "editor") focusEditor();
    else if (focus === "rail")
      app.querySelector('[data-action="rail"]')?.focus({ preventScroll: true });
    renderOverlay(focus === "overlay");

    if (scroll)
      scroll.addEventListener(
        "scroll",
        () => {
          state.scroll = scroll.scrollTop;
          placeOverlay();
        },
        { passive: true },
      );

    if (focus === "entry")
      app.querySelector(".workspace-entry button")?.focus({ preventScroll: true });
  }

  function updateWindowLayout() {
    const width = app.offsetWidth;
    const narrow = width < 840;
    const crossedBreakpoint = state.width !== undefined && narrow !== state.width < 840;
    state.width = width;

    if (state.rail === undefined || crossedBreakpoint) state.rail = !narrow;
    app.classList.toggle("narrow", narrow);
    app.classList.toggle("medium", !narrow && width < 1200);

    return crossedBreakpoint;
  }

  function resizeArtboard() {
    if (!state || app.hidden) return;

    if (updateWindowLayout() && editable()) {
      const rail = el("notes-rail");
      const focusWasInRail = rail.contains(document.activeElement);
      rail.hidden = !state.rail;
      el("rail-dismiss").hidden = !(state.width < 840 && state.rail);
      const toggle = app.querySelector('.titlebar-controls [data-action="rail"]');
      toggle.setAttribute("aria-expanded", state.rail);
      toggle.setAttribute("aria-label", state.rail ? "Hide Campaign Notes" : "Show Campaign Notes");
      const menuCheck = app.querySelector('#native-menu [data-action="rail"] > span');

      if (menuCheck) menuCheck.innerHTML = state.rail ? icon("check") : "";

      if (focusWasInRail && rail.hidden) toggle.focus({ preventScroll: true });
      updateFooter();
    }

    placeOverlay();
  }

  function focusEditor() {
    const field = editorElement();

    if (!field) return;
    const { start, end, direction } = state.selection;
    field.focus({ preventScroll: true });

    if (state.mode === "source") field.setSelectionRange(start, end, direction);
    else {
      editor.putSelection(field, text(), state.selection);
      const mapped = editor.selectionFrom(field, text());
      selectionMirror = mapped ? { raw: { ...state.selection }, mapped } : null;
    }

    el("editor-scroll").scrollTop = state.scroll;
  }

  function recordEditor({ synchronize = false } = {}) {
    const field = editorElement();

    if (!field || (document.activeElement !== field && !retainedBrowserSelection)) return;

    if (state.mode === "source") {
      if (synchronize) note().text = field.value;
      state.selection = position(
        field.selectionStart,
        field.selectionEnd,
        field.selectionDirection,
      );

      return;
    }

    if (synchronize) {
      note().text = editor.serialize(field, text());
      editor.reindexLinks(field, text());
    }

    const next = editor.selectionFrom(field, text());

    if (!next) return;

    const unchanged =
      selectionMirror &&
      ["start", "end", "direction"].every((key) => next[key] === selectionMirror.mapped[key]);

    state.selection = unchanged ? { ...selectionMirror.raw } : next;

    if (!unchanged) selectionMirror = null;
  }

  function selectScreen(next, index = 0) {
    const changed = screen !== next;
    screen = next;
    const presets = design.states[screen] || [];
    board.querySelectorAll("[data-screen]").forEach((control) => {
      if (control.dataset.screen === next) control.setAttribute("aria-current", "true");
      else control.removeAttribute("aria-current");
    });
    const components = next === "components";
    app.hidden = components;
    el("component-reference").hidden = !components;
    variants.hidden = presets.length < 2;

    if (components) {
      renderComponents();

      return;
    }

    if (changed)
      variants.innerHTML = presets
        .map(
          (item, itemIndex) =>
            '<option value="' + itemIndex + '">' + html(item.label) + "</option>",
        )
        .join("");
    variants.value = String(index);
    const preset = presets[index];
    app.style.maxWidth = preset.size ? preset.size[0] + "px" : "";
    app.style.maxHeight = preset.size ? preset.size[1] + "px" : "";
    seed(preset);
    renderApp();
  }

  function findNotes(query) {
    const needle = query.trim().toLowerCase();

    return Object.entries(state.notes)
      .filter(
        ([, record]) =>
          !needle ||
          record.title.toLowerCase().includes(needle) ||
          path(record).toLowerCase().includes(needle),
      )
      .sort(([, a], [, b]) => {
        const rank = (record) =>
          record.title.toLowerCase() === needle
            ? 0
            : record.title.toLowerCase().startsWith(needle)
              ? 1
              : 2;

        return (
          rank(a) - rank(b) || a.title.localeCompare(b.title) || path(a).localeCompare(path(b))
        );
      });
  }

  function pickerOptions() {
    const matches = findNotes(overlay.query).map(([id, record]) => ({
      kind: "existing",
      id,
      record,
    }));

    const create = validTitle(overlay.query.trim())
      ? Object.keys(design.templates).map((type) => ({ kind: "create", type }))
      : [];

    return [...matches, ...create];
  }

  function optionRow(label, detail, image, index, selected, mode) {
    return (
      '<button type="button" id="' +
      mode +
      "-option-" +
      index +
      '" tabindex="-1" class="popover-row" role="option" aria-selected="' +
      selected +
      '" data-option="' +
      index +
      '">' +
      icon(image) +
      '<span class="od-field"><span>' +
      html(label) +
      "</span>" +
      (detail ? '<span class="row-path">' + html(detail) + "</span>" : "") +
      "</span></button>"
    );
  }

  function pickerHTML() {
    const options = pickerOptions();
    const existing = options.filter((option) => option.kind === "existing").length;
    let content = existing ? '<span class="popover-group">Existing notes</span>' : "";
    options.forEach((option, index) => {
      if (index === existing)
        content +=
          '<span class="popover-group">Create “' + html(overlay.query.trim()) + "” as</span>";
      const label = option.kind === "existing" ? option.record.title : option.type;
      const image = titleOfType[option.kind === "existing" ? option.record.type : option.type];
      const detail = option.kind === "existing" ? path(option.record) : "";
      content += optionRow(label, detail, image, index, index === overlay.active, "picker");
    });

    if (overlay.query.trim() && !validTitle(overlay.query.trim())) {
      content +=
        '<p class="popover-empty inline-error">Use a note title without path separators.</p>';
    }

    return (
      '<div class="popover anchored-popover" id="anchored-popover" role="listbox" aria-label="Link or create a note">' +
      content +
      "</div>"
    );
  }

  function lookupResults() {
    const results = findNotes(overlay.query);

    if (!results.length)
      return '<div class="lookup-empty" role="status"><strong>No notes found</strong><p>Try a different title or folder path.</p></div>';

    return results
      .map(([id, record], index) =>
        optionRow(
          record.title,
          path(record),
          titleOfType[record.type],
          index,
          index === overlay.active,
          "lookup",
        ),
      )
      .join("");
  }

  function lookupHTML() {
    return sheet(
      "Find a Note",
      '<label class="field-label" for="lookup-query">Title or path</label><input id="lookup-query" class="native-input" type="search" role="combobox" ' +
        'aria-autocomplete="list" aria-expanded="true" aria-controls="lookup-results" autocomplete="off" placeholder="Search campaign notes" value="' +
        html(overlay.query) +
        '"><div class="lookup-results" id="lookup-results" role="listbox" aria-label="Matching notes">' +
        lookupResults() +
        "</div>" +
        '<div class="sheet-actions">' +
        button("Cancel", "dismiss") +
        "</div>",
      "lookup-sheet",
    );
  }

  function linkForOverlay() {
    return (
      editor
        .links(text())
        .find(
          (link) => overlay.linkStart === link.start && (!overlay.raw || overlay.raw === link.raw),
        ) || editor.links(text()).find((link) => overlay.raw && link.raw === overlay.raw)
    );
  }

  function previewHTML() {
    const link = linkForOverlay();

    if (!link) return "";
    const matches = editor.resolve(link, note(), state.notes);
    let content;

    if (matches.length === 1) {
      const [, record] = matches[0];
      const summary = record.text.split("\n").find((line) => line && !line.startsWith("#"));
      content =
        '<h3 class="popover-heading">' +
        html(record.title) +
        '</h3><span class="preview-path">' +
        html(path(record)) +
        "</span>" +
        '<p class="preview-summary">' +
        html(summary || "This note has no body text yet.") +
        '</p><div class="popover-actions">' +
        button("Follow", "follow", "primary-button") +
        "</div>";
    } else if (!matches.length) {
      content =
        '<h3 class="popover-heading unresolved-label">Unresolved link</h3><span class="preview-path">' +
        html(link.target) +
        '</span><p>The target is missing from this campaign folder.</p><div class="popover-actions">' +
        button("Find Note…", "lookup") +
        "</div>";
    } else {
      content =
        '<h3 class="popover-heading ambiguous-label">More than one note matches</h3><span class="preview-path">' +
        html(link.target) +
        '</span><p>Choose the path this link should point to.</p><div class="preview-chooser">' +
        matches
          .map(
            ([id, record]) =>
              '<button type="button" class="popover-row" data-resolve="' +
              html(id) +
              '">' +
              icon(titleOfType[record.type]) +
              '<span class="od-field"><span>' +
              html(record.title) +
              '</span><span class="row-path">' +
              html(path(record)) +
              "</span></span></button>",
          )
          .join("") +
        "</div>";
    }

    return (
      '<section class="popover anchored-popover" id="anchored-popover" aria-label="Linked note preview"><div class="popover-detail">' +
      content +
      "</div></section>"
    );
  }

  function sheet(title, body, className = "", soft = false) {
    return (
      '<div class="sheet-backdrop' +
      (soft ? " soft" : "") +
      '"><section class="sheet ' +
      className +
      '" role="dialog" aria-modal="true" aria-labelledby="sheet-title"><h2 id="sheet-title">' +
      html(title) +
      "</h2>" +
      body +
      "</section></div>"
    );
  }

  function duplicateHTML() {
    const record = state.notes[overlay.duplicate];

    return (
      '<section class="popover anchored-popover" id="anchored-popover" role="dialog" aria-labelledby="duplicate-title"><div class="popover-detail">' +
      '<h3 class="popover-heading" id="duplicate-title">A note already has this path</h3><span class="preview-path">' +
      html(path(record)) +
      '</span><p>Link the existing note or choose a different name.</p><div class="popover-actions">' +
      button("Choose Another Name", "rename") +
      button("Link Existing", "duplicate-link", "primary-button") +
      "</div></div></section>"
    );
  }

  function folderHTML() {
    return sheet(
      "Open Campaign Folder",
      '<p class="sheet-description">Choose the folder to open in Prep Vibe.</p><div class="folder-options">' +
        '<button class="popover-row" type="button" aria-pressed="true" data-action="folder-confirm">' +
        icon("folder") +
        '<span class="od-field"><span>The Glass Station Files</span><span class="row-path">Documents / The Glass Station Files</span></span></button></div>' +
        '<div class="sheet-actions">' +
        button("Cancel", "dismiss") +
        button("Open", "folder-confirm", "primary-button") +
        "</div>",
    );
  }

  function conflictHTML() {
    const local = text().split("\n")[state.conflictLine] ?? "";

    return sheet(
      "Resolve External Change",
      '<p class="sheet-description">' +
        html(path(note())) +
        " changed on disk while this draft was open.</p>" +
        '<div class="compare-grid"><div><h3>External change</h3><p>The recording says their names <mark>in reverse order.</mark></p></div>' +
        "<div><h3>Prep Vibe change</h3><p><mark>" +
        html(local) +
        "</mark></p></div></div>" +
        '<div class="sheet-actions">' +
        button("Keep External Change", "keep-external") +
        button("Keep Prep Vibe Change", "keep-local") +
        "</div>",
      "wide-sheet",
    );
  }

  function setting(label, key, choices) {
    return (
      '<div class="setting-row"><span>' +
      label +
      '</span><div class="segmented" role="group" aria-label="' +
      label +
      '">' +
      choices
        .map(([value, name]) =>
          button(
            name,
            "appearance-setting",
            "",
            'data-setting="' +
              key +
              '" data-value="' +
              value +
              '" aria-pressed="' +
              (state.appearance[key] === value) +
              '"',
          ),
        )
        .join("") +
      "</div></div>"
    );
  }

  function appearanceHTML() {
    const tones = [
      ["dark", "Station Dark"],
      ["daylight", "Station Daylight"],
    ];

    const presets = tones
      .map(
        ([tone, name]) =>
          '<button class="preset-option" type="button" data-action="appearance-setting" data-setting="tone" data-value="' +
          tone +
          '" aria-pressed="' +
          (state.appearance.tone === tone) +
          '"><span class="preset-sample' +
          (tone === "daylight" ? " light" : "") +
          '" aria-hidden="true"><b>Aa</b></span><span>' +
          name +
          "</span></button>",
      )
      .join("");

    return sheet(
      "Campaign Appearance",
      '<p class="sheet-description">The Glass Station Files</p><div class="appearance-fields">' +
        '<div class="setting-row"><span>Preset</span><div class="preset-group" role="group" aria-label="Preset">' +
        presets +
        "</div></div>" +
        setting("Accent", "accent", [
          ["violet", "Faint Violet"],
          ["amber", "Signal Amber"],
        ]) +
        setting("Prose font", "font", [
          ["charter", "Charter"],
          ["sans", "System Sans"],
        ]) +
        setting("Prose size", "size", [
          ["18", "18 pt"],
          ["21", "21 pt"],
        ]) +
        '</div><div class="appearance-sample"><p>' +
        'The crew waits outside <u>The Relay Gallery</u>.</p></div><div class="sheet-actions">' +
        button("Cancel", "dismiss") +
        button("Done", "appearance-done", "primary-button") +
        "</div>",
      "appearance-sheet",
      true,
    );
  }

  function newNoteHTML() {
    return sheet(
      "Create a Note",
      '<label class="field-label" for="first-title">Note title</label>' +
        '<input class="native-input" id="first-title" value="Departure Log" autocomplete="off"><p class="inline-error" id="title-error" hidden>Enter a title without path separators.</p>' +
        '<label class="field-label new-type-label" for="first-type">Note type</label><select class="native-input" id="first-type">' +
        Object.keys(design.templates)
          .map(
            (type) =>
              "<option" + (type === "General" ? " selected" : "") + ">" + type + "</option>",
          )
          .join("") +
        '</select><div class="sheet-actions">' +
        button("Cancel", "dismiss") +
        button("Create Note", "first-confirm", "primary-button") +
        "</div>",
    );
  }

  function menuRows(items) {
    return items
      .map((item) => {
        if (!item) return '<span class="menu-divider" role="separator"></span>';
        const [label, action, key = "", marked = false, enabled = true, focused = false] = item;

        return (
          '<button type="button" role="menuitem" class="menu-row' +
          (focused ? " menu-highlight" : "") +
          '" data-action="' +
          action +
          '"' +
          (enabled ? "" : " disabled") +
          "><span>" +
          (marked ? icon("check") : "") +
          "</span><span>" +
          html(label) +
          '</span><span class="menu-key">' +
          html(key) +
          "</span></button>"
        );
      })
      .join("");
  }

  function menuHTML() {
    const hasNote = editable();
    const context = overlay.type === "context";
    const link = context ? linkForOverlay() : null;

    const settingsItems = [
      ["Campaign Appearance…", "appearance", "", false, hasNote, overlay.simulated],
      null,
      ["Show Campaign Notes", "rail", "", state.rail, hasNote],
      ["Markdown Source", "toggle-source", "⌘⇧M", state.mode === "source", hasNote],
      ["Keyboard Shortcuts", "shortcuts"],
    ];

    const contextItems = link
      ? [
          ["Preview Linked Note", "context-preview", "", false, true, true],
          [
            "Follow Link",
            "follow",
            "⌘↵",
            false,
            editor.resolve(link, note(), state.notes).length === 1,
          ],
          null,
          ["Copy Link", "copy-link"],
        ]
      : [
          ["Find Note…", "lookup", "⌘⇧K"],
          ["Markdown Source", "toggle-source", "⌘⇧M", state.mode === "source"],
        ];

    return (
      '<div class="native-menu" role="menu" id="native-menu" aria-label="' +
      (context ? "Document context menu" : "Settings") +
      '">' +
      menuRows(context ? contextItems : settingsItems) +
      "</div>"
    );
  }

  function renderOverlay(focus = false) {
    const layer = el("app-overlays");

    if (!layer) return;
    let content = "";

    if (overlay) {
      const contentFor = {
        picker: pickerHTML,
        duplicate: duplicateHTML,
        lookup: lookupHTML,
        preview: previewHTML,
        conflict: conflictHTML,
        appearance: appearanceHTML,
        menu: menuHTML,
        context: menuHTML,
        folder: folderHTML,
        "first-note": newNoteHTML,
        shortcuts: () =>
          sheet(
            "Keyboard Shortcuts",
            '<dl class="shortcut-reference"><dt>⌘⇧K</dt><dd>Find Note</dd><dt>⌘⇧M</dt><dd>Switch Editor View</dd>' +
              '<dt>⌘↵</dt><dd>Follow Link</dd><dt>⌘⇧↵</dt><dd>Return to Previous Note</dd></dl><div class="sheet-actions">' +
              button("Done", "dismiss", "primary-button") +
              "</div>",
          ),
      };

      content = contentFor[overlay.type]();
    }

    const showCaret =
      editable() &&
      state.mode !== "source" &&
      state.selection.start === state.selection.end &&
      document.activeElement !== editorElement() &&
      (!overlay || ["picker", "preview", "duplicate", "context"].includes(overlay.type));

    layer.innerHTML =
      content +
      (showCaret ? '<span class="design-caret" id="design-caret" aria-hidden="true"></span>' : "");
    el("settings-menu-trigger").setAttribute("aria-expanded", overlay?.type === "menu");
    placeOverlay();
    updateFooter();
    updateActiveRow();

    if (focus && overlay) {
      const first = layer.querySelector(
        '#lookup-query, #first-title, [role="menuitem"]:not(:disabled), .sheet .primary-button, .popover .primary-button, .preview-chooser button, .popover-actions button',
      );

      first?.focus({ preventScroll: true });
    }
  }

  function anchorAt(offset) {
    const viewport = el("editor-scroll");

    if (!viewport) return null;
    let box;

    if (state.mode === "source") {
      const lines = editor.getLines(text());
      const line = lines.find((row) => offset <= row.offset + row.raw.length) || lines.at(-1);
      const paint = el("source-paint").children[line.index];
      const walk = document.createTreeWalker(paint, NodeFilter.SHOW_TEXT);
      let left = Math.max(0, offset - line.offset);
      let current = walk.nextNode();

      while (current && left > current.length) {
        left -= current.length;
        current = walk.nextNode();
      }

      if (current) {
        const range = document.createRange();
        range.setStart(current, left);
        range.collapse(true);
        box = range.getBoundingClientRect();
      } else box = paint.getBoundingClientRect();
    } else {
      box = editor.rangeFor(editorElement(), text(), position(offset)).getBoundingClientRect();
    }

    const view = viewport.getBoundingClientRect();

    if (!box || (!box.height && !box.width) || box.bottom < view.top || box.top > view.bottom)
      return null;

    return box;
  }

  function placeOverlay() {
    if (!state || app.hidden) return;
    const pop = el("anchored-popover");
    const menu = el("native-menu");
    const caret = el("design-caret");

    if (!pop && !menu && !caret) return;
    const origin = app.getBoundingClientRect();
    const x = (value) => value - origin.left - app.clientLeft;
    const y = (value) => value - origin.top - app.clientTop;
    const link = overlay && ["preview", "context"].includes(overlay.type) ? linkForOverlay() : null;
    const anchor = anchorAt(link ? link.start + link.leading : state.selection.end);

    if (caret) {
      const point = anchorAt(state.selection.end);
      caret.hidden = !point;

      if (point) {
        caret.style.left = x(point.left) + "px";
        caret.style.top = y(point.top) + 2 + "px";
        caret.style.height = Math.max(14, y(point.bottom) - y(point.top) - 3) + "px";
      }
    }

    if (menu && overlay.type === "menu") {
      const box = el("settings-menu-trigger").getBoundingClientRect();
      menu.style.left = Math.max(8, x(box.left)) + "px";
      menu.style.top = Math.max(8, y(box.top) - menu.offsetHeight - 4) + "px";

      return;
    }

    const panel = pop || menu;

    if (!panel) return;
    const workspace = app.querySelector(".workspace").getBoundingClientRect();
    const viewport = el("editor-scroll")?.getBoundingClientRect();
    const minX = 8;
    const maxX = app.clientWidth - 8;
    const minY = y(viewport?.top ?? workspace.top) + 8;
    const maxY = y(viewport?.bottom ?? workspace.bottom) + 4;

    if (pop) panel.style.maxHeight = Math.max(140, maxY - minY - 16) + "px";
    const pointX = overlay.point ? x(overlay.point.x) : anchor ? x(anchor.left) : minX + 16;
    const pointTop = overlay.point ? y(overlay.point.y) : anchor ? y(anchor.top) : minY + 12;
    const pointBottom = overlay.point ? pointTop : anchor ? y(anchor.bottom) : pointTop;
    const left = Math.max(minX, Math.min(pointX - 10, maxX - panel.offsetWidth));

    const top =
      pointBottom + panel.offsetHeight + 8 <= maxY
        ? pointBottom + 6
        : Math.max(minY, Math.min(pointTop - panel.offsetHeight - 6, maxY - panel.offsetHeight));

    panel.style.left = left + "px";
    panel.style.top = top + "px";
  }

  function updateActiveRow() {
    if (!overlay || !["picker", "lookup"].includes(overlay.type)) return;
    const active = el(overlay.type + "-option-" + overlay.active);
    const host = overlay.type === "lookup" ? el("lookup-query") : editorElement();

    if (!host) return;

    if (overlay.type === "picker") {
      host.setAttribute("aria-controls", "anchored-popover");
      host.setAttribute("aria-autocomplete", "list");
    }

    if (active) host.setAttribute("aria-activedescendant", active.id);
    else host.removeAttribute("aria-activedescendant");
  }

  function dismiss({ restore = true } = {}) {
    const previous = overlay;

    if (!previous) return;
    overlay = null;

    if (previous.type === "appearance" && previous.prior) {
      state.appearance = previous.prior;
      appearanceClass();
    }

    const field = editorElement();
    field?.removeAttribute("aria-activedescendant");
    field?.removeAttribute("aria-controls");
    field?.removeAttribute("aria-autocomplete");

    if (restore && previous.type === "lookup" && previous.snapshot) {
      restoreSnapshot(previous.snapshot);

      return;
    }

    if (restore && previous.type === "menu" && !previous.simulated)
      el("settings-menu-trigger").focus({ preventScroll: true });
    else if (restore && editable()) focusEditor();
    else if (restore) app.querySelector(".workspace-entry button")?.focus({ preventScroll: true });
    renderOverlay();
  }

  function open(type, extra = {}) {
    recordEditor();
    overlay = { type, active: 0, query: "", snapshot: snapshot(), ...extra };

    if (type === "appearance") overlay.prior = { ...state.appearance };
    renderOverlay(!["picker", "preview", "duplicate"].includes(type));
  }

  function restoreSnapshot(previous) {
    Object.assign(state, {
      note: previous.note,
      mode: previous.mode,
      selection: { ...previous.selection },
      scroll: previous.scroll,
      rail: previous.rail,
    });
    overlay = null;
    renderApp(previous.focus);
  }

  function gotoNote(id, { capture = false } = {}) {
    if (!state.notes[id]) return;

    if (capture) state.visits.push(overlay?.snapshot || snapshot());
    clearTimeout(saveTimer);
    state.note = id;
    state.selection = position(state.notes[id].text.startsWith("# ") ? 2 : 0);
    state.scroll = 0;
    state.save = "";

    if (state.width < 840) state.rail = false;
    overlay = null;
    renderApp("editor");
  }

  function followLink() {
    recordEditor();

    const link =
      overlay?.type === "preview" || overlay?.type === "context" ? linkForOverlay() : currentLink();

    if (!link) return;
    const matches = editor.resolve(link, note(), state.notes);

    if (matches.length === 1) gotoNote(matches[0][0], { capture: true });
    else open("preview", { raw: link.raw, linkStart: link.start });
  }

  function makeNote(title, type) {
    const headings = design.templates[type].map((section) => "## " + section + "\n\n");

    return {
      title,
      type,
      folder: design.groupTypes[type],
      text: "# " + title + "\n\n" + headings.join(""),
    };
  }

  function replaceRange(start, end, insertion) {
    note().text = text().slice(0, start) + insertion + text().slice(end);
    state.selection = position(start + insertion.length);
    selectionMirror = null;
    overlay = null;
    renderApp("editor");
  }

  function insertLink(id) {
    const match = overlay;

    if (!match || !state.notes[id]) return;
    replaceRange(match.start, match.end, editor.rawLink(note(), state.notes[id]));
  }

  function choosePicker(index) {
    const option = pickerOptions()[index];

    if (!option) return;

    if (option.kind === "existing") {
      insertLink(option.id);

      return;
    }

    const title = overlay.query.trim();

    if (!validTitle(title)) return;
    const record = makeNote(title, option.type);

    const duplicate = Object.entries(state.notes).find(
      ([, existing]) => path(existing).toLowerCase() === path(record).toLowerCase(),
    );

    if (duplicate) {
      overlay = { ...overlay, type: "duplicate", duplicate: duplicate[0] };
      renderOverlay(true);

      return;
    }

    const id = "note-" + Object.keys(state.notes).length;
    state.notes[id] = record;
    insertLink(id);
  }

  function validTitle(title) {
    return title && !/[\\/\[\]<>:"|?*]/.test(title) && !/^\.+$/.test(title);
  }

  function triggerPicker() {
    if (overlay && overlay.type !== "picker") return;
    const { start, end } = state.selection;
    const lineStart = start ? text().lastIndexOf("\n", start - 1) + 1 : 0;
    const phrase = text().slice(lineStart, start);
    const typed = start === end && phrase.match(/(?:^|[\s(])@([^@\[\]\n]*)$/);

    if (typed) {
      const query = typed[1];
      const active = overlay?.query === query ? overlay.active : 0;
      overlay = { type: "picker", query, start: start - query.length - 1, end: start, active };
      renderOverlay();
    } else if (overlay) dismiss({ restore: false });
  }

  function setOption(index) {
    overlay.active = index;
    el(overlay.type === "picker" ? "anchored-popover" : "lookup-results")
      ?.querySelectorAll("[data-option]")
      .forEach((row) => row.setAttribute("aria-selected", Number(row.dataset.option) === index));
    updateFooter();
    updateActiveRow();
  }

  function chooseLookup(index) {
    const result = findNotes(overlay.query)[index];

    if (result) gotoNote(result[0]);
  }

  function setSave(next) {
    state.save = next;
    el("save-indicator").innerHTML = saveIndicatorHTML();
    el("save-region").innerHTML = saveIssueHTML();
    placeOverlay();
  }

  function retrySave() {
    dismiss();
    clearTimeout(saveTimer);
    setSave("pending");
    saveTimer = setTimeout(() => {
      setSave("saved");
      saveTimer = setTimeout(() => setSave(""), 1800);
    }, 720);
  }

  function keepChange(useExternal) {
    if (useExternal) {
      const lines = text().split("\n");
      lines.splice(state.conflictLine, 1, design.external);
      note().text = lines.join("\n");
      state.selection = position(suffixIn(text(), design.external));
    }

    overlay = null;
    renderApp("editor");
    retrySave();
  }

  function finishFolder() {
    state.folder = "open";
    state.rail = state.width >= 840;
    overlay = null;
    renderApp("editor");
  }

  function firstNote() {
    const title = el("first-title").value.trim();
    el("title-error").hidden = validTitle(title);

    if (!validTitle(title)) {
      el("first-title").focus({ preventScroll: true });

      return;
    }

    const entry = makeNote(title, el("first-type").value);
    state.notes = { first: entry };
    state.note = "first";
    state.selection = position(entry.text.length);
    finishFolder();
  }

  function toggleRail() {
    recordEditor();
    state.rail = !state.rail;
    overlay = null;
    renderApp(state.rail ? "rail" : "editor");
  }

  function toggleSource() {
    recordEditor();
    state.mode = state.mode === "source" ? "formatted" : "source";
    overlay = null;
    renderApp("editor");
  }

  function appearanceChange(control) {
    const { setting: key, value } = control.dataset;
    state.appearance[key] = value;
    appearanceClass();
    renderOverlay();
    app
      .querySelector('[data-setting="' + key + '"][data-value="' + value + '"]')
      .focus({ preventScroll: true });
  }

  function returnToNote() {
    const previous = state.visits.pop();

    if (previous) restoreSnapshot(previous);
  }

  function linkContext(link, point) {
    state.selection = position(link.start + link.leading);
    focusEditor();
    open("context", { raw: link.raw, linkStart: link.start, point });
  }

  function newLinkLabel(id) {
    const link = linkForOverlay();

    if (link)
      replaceRange(link.start, link.end, editor.rawLink(note(), state.notes[id], link.label));
  }

  const actions = {
    dismiss: () => dismiss(),
    "settings-menu": () => (overlay?.type === "menu" ? dismiss() : open("menu")),
    rail: toggleRail,
    "toggle-source": toggleSource,
    lookup: () => open("lookup"),
    follow: followLink,
    "folder-open": () => open("folder"),
    "folder-confirm": finishFolder,
    "folder-retry": finishFolder,
    "folder-first": () => open("first-note"),
    "first-confirm": firstNote,
    conflict: () => open("conflict"),
    "keep-external": () => keepChange(true),
    "keep-local": () => keepChange(false),
    "save-retry": retrySave,
    appearance: () => open("appearance"),
    "appearance-setting": appearanceChange,
    "appearance-done": () => {
      overlay = null;
      focusEditor();
      renderOverlay();
    },
    "duplicate-link": () => insertLink(overlay.duplicate),
    rename: () => {
      state.selection = position(overlay.start + 1, overlay.end);
      dismiss();
    },
    "context-preview": () => {
      const link = linkForOverlay();

      if (link) open("preview", { raw: link.raw, linkStart: link.start });
    },
    "copy-link": () => {
      const value = linkForOverlay()?.raw;

      if (value) navigator.clipboard?.writeText(value).catch(() => {});
      dismiss();
    },
    shortcuts: () => open("shortcuts"),
  };

  function applySelectionInput() {
    recordEditor({ synchronize: true });

    if (state.mode === "source")
      el("source-paint").innerHTML = editor.sourcePaint(text(), state.selection);
    triggerPicker();
    updateFooter();
  }

  board.addEventListener("click", (event) => {
    const control = event.target.closest("button[data-screen]");

    if (control) selectScreen(control.dataset.screen);
  });
  variants.addEventListener("change", () => selectScreen(screen, Number(variants.value)));

  app.addEventListener("pointerdown", (event) => {
    retainedBrowserSelection = editable() && document.activeElement === editorElement();

    if (retainedBrowserSelection) recordEditor();

    if (overlay?.type === "picker" && event.target.closest("[data-option]")) event.preventDefault();
  });

  app.addEventListener("click", (event) => {
    const target = event.target;
    const option = target.closest("[data-option]");

    if (option && overlay?.type === "picker") {
      choosePicker(Number(option.dataset.option));

      return;
    }

    if (option && overlay?.type === "lookup") {
      chooseLookup(Number(option.dataset.option));

      return;
    }

    const resolve = target.closest("[data-resolve]");

    if (resolve) {
      newLinkLabel(resolve.dataset.resolve);

      return;
    }

    const action = target.closest("[data-action]");

    if (action) {
      actions[action.dataset.action]?.(action);

      return;
    }

    const row = target.closest("[data-note]");

    if (row) {
      gotoNote(row.dataset.note);

      return;
    }

    const selectedLink = target.closest("[data-link]");

    if (selectedLink && window.getSelection()?.isCollapsed) {
      const link = editor
        .links(text())
        .find((candidate) => candidate.start === Number(selectedLink.dataset.link));

      if (link) {
        state.selection = position(link.start + link.leading + Math.min(1, link.label.length));
        focusEditor();
        open("preview", { raw: link.raw, linkStart: link.start });
      }

      return;
    }

    if (
      overlay &&
      (target.classList.contains("sheet-backdrop") ||
        (!target.closest("#app-overlays") &&
          ["picker", "preview", "context", "menu"].includes(overlay.type)))
    ) {
      dismiss({ restore: !target.closest(".document, .source-input, #rail-query") });
    }
  });

  app.addEventListener(
    "toggle",
    (event) => {
      const name = event.target.dataset.group;

      if (name && !state.railQuery.trim()) {
        if (event.target.open) state.collapsed.delete(name);
        else state.collapsed.add(name);
      }
    },
    true,
  );

  app.addEventListener("contextmenu", (event) => {
    if (
      !editable() ||
      event.target.id === "rail-query" ||
      !event.target.closest("#editor-scroll, .notes-rail")
    )
      return;
    event.preventDefault();
    recordEditor();
    const point = { x: event.clientX, y: event.clientY };
    const linkNode = event.target.closest("[data-link]");

    const link = linkNode
      ? editor.links(text()).find((candidate) => candidate.start === Number(linkNode.dataset.link))
      : currentLink();

    if (link) linkContext(link, point);
    else open("context", { point });
  });

  function updateRailShortcuts(event) {
    if (event.target.id === "rail-query") queueMicrotask(updateFooter);
  }

  app.addEventListener("focusin", updateRailShortcuts);
  app.addEventListener("focusout", updateRailShortcuts);

  app.addEventListener("input", (event) => {
    if (event.target.id === "rail-query") {
      filterRail(event.target.value);
    } else if (event.target.id === "lookup-query" && overlay?.type === "lookup") {
      overlay.query = event.target.value;
      overlay.active = 0;
      el("lookup-results").innerHTML = lookupResults();
      updateActiveRow();
      updateFooter();
    } else if (editable() && event.target === editorElement()) {
      selectionMirror = null;
      applySelectionInput();
    }
  });

  app.addEventListener("beforeinput", (event) => {
    if (event.target.id !== "formatted-editor" || event.isComposing || !event.cancelable) return;
    recordEditor();
    const { start, end } = state.selection;

    if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
      event.preventDefault();
      replaceRange(start, end, "\n");
    } else if (
      event.inputType === "insertText" &&
      event.data !== null &&
      start === end &&
      editor.links(text()).some((link) => link.end === start)
    ) {
      event.preventDefault();
      replaceRange(start, end, event.data);
      triggerPicker();
    }
  });

  app.addEventListener("paste", (event) => {
    if (event.target.id !== "formatted-editor") return;
    const value = event.clipboardData?.getData("text/plain");

    if (value === undefined) return;
    event.preventDefault();
    recordEditor();
    replaceRange(state.selection.start, state.selection.end, value.replace(/\r\n?/g, "\n"));
    triggerPicker();
  });

  document.addEventListener("selectionchange", () => {
    if (app.hidden || !editable() || document.activeElement !== editorElement()) return;
    recordEditor();

    if (state.mode === "source") {
      el("source-paint").innerHTML = editor.sourcePaint(text(), state.selection);
    }

    const caret = el("design-caret");

    if (caret) caret.hidden = true;
    updateFooter();
  });

  function navigateOptions(event) {
    if (overlay.type === "picker" || overlay.type === "lookup") {
      const picker = overlay.type === "picker";
      const count = picker ? pickerOptions().length : findNotes(overlay.query).length;

      if (!count) return false;

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        setOption((overlay.active + (event.key === "ArrowDown" ? 1 : count - 1)) % count);

        return true;
      }

      if (
        event.key === "Enter" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        (document.activeElement === editorElement() ||
          document.activeElement === el("lookup-query") ||
          overlay.simulated)
      ) {
        if (picker) choosePicker(overlay.active);
        else chooseLookup(overlay.active);

        return true;
      }
    }

    if (
      ["menu", "context"].includes(overlay.type) &&
      ["ArrowDown", "ArrowUp"].includes(event.key)
    ) {
      const rows = [...el("native-menu").querySelectorAll("button:not(:disabled)")];
      const active = rows.indexOf(document.activeElement);

      const next =
        active < 0 ? 0 : (active + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length;

      rows[next]?.focus();

      return true;
    }

    return false;
  }

  function tabWithinSheet(event) {
    const dialog = app.querySelector(".sheet");

    if (!dialog || !app.contains(document.activeElement)) return false;

    const controls = [
      ...dialog.querySelectorAll(
        "button:not(:disabled), input:not(:disabled), select:not(:disabled)",
      ),
    ];

    const active = controls.indexOf(document.activeElement);
    const wrap = event.shiftKey ? active <= 0 : active === controls.length - 1;

    if (wrap) {
      controls[event.shiftKey ? controls.length - 1 : 0]?.focus({ preventScroll: true });

      return true;
    }

    return false;
  }

  window.addEventListener("keydown", (event) => {
    if (!state || app.hidden || event.isComposing || event.target === variants) return;
    const key = event.key.toLowerCase();
    const command = event.metaKey || event.ctrlKey;

    if (!overlay && !command && event.target.id === "rail-query" && state.railQuery) {
      if (key === "escape") {
        event.preventDefault();
        event.target.value = "";
        filterRail("");

        return;
      }

      if (key === "enter" && state.railQuery.trim()) {
        event.preventDefault();
        el("rail-results").querySelector(".rail-group[open] [data-note]")?.click();

        return;
      }
    }

    if (key === "escape" && (overlay || (state.width < 840 && state.rail))) {
      event.preventDefault();

      if (overlay) dismiss();
      else toggleRail();

      return;
    }

    if (overlay && key === "tab" && tabWithinSheet(event)) {
      event.preventDefault();

      return;
    }

    if (overlay && navigateOptions(event)) {
      event.preventDefault();

      return;
    }

    if (overlay?.type === "first-note" && key === "enter" && event.target.id === "first-title") {
      event.preventDefault();
      firstNote();

      return;
    }

    if (command && !event.shiftKey && key === "o" && !overlay) {
      event.preventDefault();
      open("folder");

      return;
    }

    if (!editable()) return;

    if (command && event.shiftKey && key === "k" && (!overlay || overlay.type === "preview")) {
      event.preventDefault();
      open("lookup");
    } else if (command && event.shiftKey && key === "m" && !overlay) {
      event.preventDefault();
      toggleSource();
    } else if (command && event.shiftKey && key === "enter" && !overlay && state.visits.length) {
      event.preventDefault();
      returnToNote();
    } else if (
      command &&
      !event.shiftKey &&
      key === "enter" &&
      (!overlay || overlay.type === "preview") &&
      (currentLink() || overlay)
    ) {
      event.preventDefault();
      followLink();
    } else if (command && !event.shiftKey && key === "s" && !overlay) {
      event.preventDefault();
      retrySave();
    } else if (
      !command &&
      ["backspace", "delete"].includes(key) &&
      event.target.id === "formatted-editor"
    ) {
      recordEditor();
      const { start, end } = state.selection;
      const left = key === "backspace" && start === end ? Math.max(0, start - 1) : start;
      const right = key === "delete" && start === end ? Math.min(text().length, end + 1) : end;

      if (text().slice(left, right).includes("\n")) {
        event.preventDefault();
        replaceRange(left, right, "");
      }
    }
  });

  function shortcutDemo(label, commands) {
    return (
      '<div class="shortcut-demo"><strong>' +
      label +
      '</strong><div class="shortcut-strip">' +
      commands.map(([key, name]) => "<span><kbd>" + key + "</kbd>" + name + "</span>").join("") +
      "</div></div>"
    );
  }

  function componentPanel(title, content, wide = false) {
    return (
      '<section class="component-panel' +
      (wide ? " wide" : "") +
      '"><h3>' +
      title +
      "</h3>" +
      content +
      "</section>"
    );
  }

  function renderComponents() {
    const tokens = getComputedStyle(document.documentElement);

    const tones = design.roles
      .map(
        ([role, token]) =>
          '<div class="color-row"><strong>' +
          role +
          "</strong>" +
          ["dark", "daylight"]
            .map((preset) => {
              const color = tokens.getPropertyValue("--station-" + preset + "-" + token).trim();

              return (
                '<span><i style="--swatch:' +
                color +
                '" aria-hidden="true"></i><code>' +
                color +
                "</code></span>"
              );
            })
            .join("") +
          "</div>",
      )
      .join("");

    const types = Object.entries(design.templates)
      .map(
        ([type, headings]) =>
          '<div class="template-sample"><h4>' +
          type +
          "</h4>" +
          "<pre>" +
          html(["# Title", ...headings.map((heading) => "## " + heading)].join("\n\n")) +
          (headings.length ? "" : "\n\n") +
          "</pre>" +
          (headings.length ? "" : "<p>Blank, editable body</p>") +
          "</div>",
      )
      .join("");

    const documentTypes =
      '<div class="type-spec"><div class="type-title">Signal at Glass Station</div><small>Avenir Next Medium · 36 pt / 42</small>' +
      '<div class="type-heading">Opening Beat</div><small>SF Pro Semibold · 18 pt / 24</small>' +
      '<div class="type-prose">The recording says their names.</div><small>Charter · 18 pt / 28.3 · 55–70 characters</small>' +
      '<div class="type-code">## Opening Beat</div><small>SF Mono · 14 pt / 23</small>' +
      '<div class="type-control">Settings</div><small>SF Pro · 13 pt controls / 11 pt footer</small></div>';

    const measurement =
      '<dl class="measurement-list"><div><dt>Window</dt><dd>A full-height notes rail beside a continuous writing surface.</dd></div>' +
      "<div><dt>Titlebar</dt><dd>48 pt. Window controls sit at the top left. The campaign path and save indicator share the canvas color.</dd></div>" +
      "<div><dt>Notes rail</dt><dd>Search titles and paths above collapsible folder groups. Use 224 pt at wide widths, 200 pt at medium widths, and an overlay below 840 pt.</dd></div>" +
      "<div><dt>Canvas</dt><dd>One centered text column. 48 pt desktop and 32 pt narrow side padding.</dd></div>" +
      "<div><dt>Floating panels</dt><dd>Elevated fill, a 1 pt border, and a shadow for popovers, menus, and sheets.</dd></div>" +
      "<div><dt>Spacing</dt><dd>4 pt rhythm. 8 pt inline gaps, 12 pt prose rhythm, 24–32 pt between sections.</dd></div>" +
      "<div><dt>Footer</dt><dd>Shortcut hints float at bottom right and brighten on hover. Settings remains at bottom left.</dd></div></dl>";

    const states =
      '<div class="sample-list"><div><span class="sample-selected">Signal at Glass Station</span><strong>Selected note</strong></div>' +
      '<div><span class="sample-focused">Location</span><strong>Focused picker row</strong></div>' +
      '<div><span class="sample-text-selected">The recording says their names.</span><strong>Selected text</strong></div>' +
      '<div><span class="sample-normal">No notes found</span><strong>Empty lookup</strong></div>' +
      '<div><span class="sample-warning">More than one note matches</span><strong>Warning</strong></div>' +
      '<div><span class="sample-error">Couldn’t save changes</span><strong>Retryable error</strong></div></div>';

    const footer =
      '<div class="shortcut-demos">' +
      shortcutDemo("Writing", [
        ["⌘⇧K", "Find Note"],
        ["⌘⇧M", "Markdown Source"],
      ]) +
      shortcutDemo("Note picker", [
        ["↑↓", "Select"],
        ["↵", "Create and Link"],
        ["Esc", "Dismiss"],
      ]) +
      shortcutDemo("Linked note", [
        ["⌘⇧↵", "Return"],
        ["⌘⇧K", "Find Note"],
        ["⌘⇧M", "Markdown Source"],
      ]) +
      "</div>";

    const palette =
      '<div class="palette"><div class="color-row color-labels"><strong>Role</strong><span>Station Dark</span><span>Station Daylight</span></div>' +
      tones +
      "</div>";

    el("component-reference").innerHTML =
      componentPanel("Document typography", documentTypes) +
      componentPanel("Window and spacing", measurement) +
      componentPanel("Campaign color roles", palette, true) +
      componentPanel("Focus and feedback", states) +
      componentPanel("Contextual shortcut footer", footer) +
      componentPanel(
        "Editable Markdown templates",
        '<div class="template-grid">' + types + "</div>",
        true,
      );
  }

  if ("ResizeObserver" in window) new ResizeObserver(resizeArtboard).observe(app);
  else window.addEventListener("resize", resizeArtboard);
  selectScreen("writing");
})();
