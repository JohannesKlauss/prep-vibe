# Native PFM documents

Every managed `.md` file is Penguin-Flavoured Markdown (PFM), using the grammar of the pinned `mdsvex@1.2.0` and `@mdsvex/parse@1.2.0` packages. Prep Vibe opens the snapshot directly in CodeMirror and hides recognized frontmatter and HTML comments. Existing `<!-- prep-vibe: pfm-v1 -->` comments remain protected source. The snapshot retains authored UTF-16 offsets after the workspace layer separates its BOM and line endings. Opening and switching between Edit and Read perform zero writes. [Native PFM issue #159](https://github.com/JohannesKlauss/prep-vibe/issues/159) · [Editor design #60](https://github.com/JohannesKlauss/prep-vibe/issues/60)

## Source-backed interpretation

The CodeMirror state field stores `projectPfm(markdownLf, context)` for the current text and catalog. Selection changes reuse it. The document retains the authored text and classifies native parser nodes by source span. It indexes native link and image uses and definitions, resolves campaign destinations through the shared campaign resolver, and exposes the same interpretation to editor decorations, reading, search, summary cards, headings and backlink cleanup.

Recognized container directives declare editable PFM bodies. Directive titles hold labels. Structured field keys display their authored text and only their values can contain live links. Image descriptions are structured text. Code fences and unsupported constructs are literal regions. The document keeps definitions inside unsupported regions out of the binding calculation. Extend this classification when adding a block so search, reading and structural edits pick up the same boundary. The Delete workflow never needs a branch for a new block’s body.

Use native relative Markdown links and reference links. A complete reference with no matching definition stays visible as authored. Percent characters are ordinary source in labels. Built-in components with static props use standalone self-closing tags.

```svelte
<NoteEmbed destination="../Rooms/Relay%20Gallery.md" />
<NoteEmbed destination="../Rooms/Relay%20Gallery.md" anchor="8e9b848f-7d53-4a46-964a-a4751efbc275" />
<NpcStatBlock label="Mara" note="../NPCs/Relay%20Custodian.md" />
```

The reader applies app-owned mdsvex plugins over the document’s parse source. Plugins replace unsupported nodes with Svelte-rendered text and map validated app components to local components. Display changes preserve bindings and UTF-16 positions. Raw HTML, scripts, expressions and arbitrary component props stay inert. Parser failures can fall back to literal text while the editor keeps the source available.

## Structural edits

The document exposes `referencesTo(target)` and `planUnlink(links, definitions)`. The planner removes the selected wrappers, preserves the authored label and checks the resulting native syntax, custom block layout and surviving bindings. A definition remains when removing it would change a remaining link, image or other visible content. The planner returns ordered, disjoint range edits or an unsafe result. It receives the revision’s source and performs no file I/O.

Delete chooses the note to remove, reads campaign snapshots and open drafts, and builds the preview from the document’s results. It stops before Trash if an unsafe source requires manual changes. After Trash it saves the verified edits using the existing draft and line-ending rules. If the save reply is missing, cleanup stops and reads only the attempted note. A matching write updates the editor at the verified revision. An unresolved save retires the cached editor so reopening reads the disk. Undo inside an edited note and file-only Restore of the trashed note remain distinct actions.

```mermaid
flowchart LR
  S[Note snapshot] --> D[PFM document]
  D --> E[Editor decorations]
  D --> R[Reader and search passages]
  D --> U[Unlink plan]
  U --> P[Delete preview]
  P --> W[Trash and draft saves]
```

Typing, pasting and Undo continue using CodeMirror edits and ordinary autosave. The editor accepts incomplete syntax such as an unmatched bracket or an unfinished block. Structural edits reject unsafe transformations without preventing ordinary saves. The Rust workspace layer validates the revision, line ending entries and UTF-16 bounds before replacing a file.

## Verification

- Open marked and unmarked notes through the Notes Rail and compare bytes through open, edit and reopen. Exercise mixed line endings, Unicode and BOM preservation with the native workspace tests.
- Generate native inline, full and collapsed reference uses with known relationships, apply short unlink sequences and compare reopened meaning and exact source.
- In WKWebView, compare Edit, Read, search and Delete for links in editable and literal regions, including the unresolved `[Gate][r%%hidden%%ef]` spelling. Confirm the preview, saved bytes and file-only Restore.
