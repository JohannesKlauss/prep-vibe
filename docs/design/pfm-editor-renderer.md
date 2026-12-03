# Design v1 — PFM editor and mdsvex renderer

[Design v1](https://github.com/JohannesKlauss/prep-vibe/issues/60#issuecomment-7391875996) received [owner approval](https://github.com/JohannesKlauss/prep-vibe/issues/60#issuecomment-7392138995). Production baseline is merge `534ccec4519089656a22f646099b1084fe2dee92`, which contains the #52 draft work. GitHub still lists #52 as an open dependency. [PFM issue #60](https://github.com/JohannesKlauss/prep-vibe/issues/60) · [Draft merge #59](https://github.com/JohannesKlauss/prep-vibe/pull/59) · [Design approval workflow](https://github.com/JohannesKlauss/prep-vibe/issues/41#issuecomment-7381801811)

## Scope

Use Penguin-Flavoured Markdown (PFM) in the writing canvas and add a read view for the open draft. Switching views keeps the CodeMirror session mounted so returning to Edit restores its selection, scroll and history. The integration covers headings, emphasis, links, inline code and the NPC stat block, callout and timeline sample directives. The sample NPC uses a campaign note reference and sample stats, with a readable unavailable state. Rich paste, formatting commands, link navigation and export assembly have their own issues. [PFM specification](https://github.com/pngwn/MDsveX/blob/efcca0f/PFM.md) · [Writing commands #53](https://github.com/JohannesKlauss/prep-vibe/issues/53) · [Prep and PDF #11](https://github.com/JohannesKlauss/prep-vibe/issues/11)

Pin `mdsvex@1.2.0`, `@mdsvex/parse@1.2.0` and `@mdsvex/migrate@0.2.1` after the seven-day cooldown. The mdsvex runtime first shipped in 1.2.0. Its direct release reaches seven days at 16:03:48.594 UTC on December 8, 2026. A frozen pnpm install must also validate the locked transitive graph. [mdsvex release](https://github.com/pngwn/MDsveX/releases/tag/mdsvex%401.2.0) · [npm publication metadata](https://registry.npmjs.org/mdsvex) · [Dependency policy](https://github.com/JohannesKlauss/prep-vibe/blob/534ccec4519089656a22f646099b1084fe2dee92/pnpm-workspace.yaml)

## Domain and type design

```ts
type NoteFormat = "pfm" | "obsidian";
type FormatSignal = { kind: "marked-pfm"; marker: SourceRange } | { kind: "needs-choice" };

type SourceRange = { fromUtf16: number; toUtf16: number };
type SourceSelection = { anchor: number; head: number };
type SourceDocument = Pick<Snapshot, "markdownLf" | "lineEndings">;
type PreparedNote = {
  source: SourceDocument;
  preparation: Option<EditStep>;
  importNotices: readonly string[];
};
type PreparationError = "conversion-failed";

declare function detectNoteFormat(source: SourceDocument): FormatSignal;
declare function prepareNote(
  snapshot: Snapshot,
  selection: NoteFormat,
): Result<PreparedNote, PreparationError>;

type NoteLink =
  | { kind: "campaign-note"; path: NotePath; fragment: string }
  | { kind: "inert"; destination: string };

type InlineSpan =
  | { kind: "strong" | "emphasis" | "code"; range: SourceRange; content: SourceRange }
  | { kind: "link"; range: SourceRange; content: SourceRange; target: NoteLink };
type BlockSpan =
  | { kind: "heading"; range: SourceRange; content: SourceRange; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { kind: "list-item"; range: SourceRange; marker: SourceRange; ordered: boolean };
type Directive =
  | { kind: "npc-stat-block"; label: string; note: NoteLink }
  | { kind: "callout"; label: string; tone: "info" | "warning" }
  | { kind: "timeline"; label: string };
type DirectiveSpan = {
  value: Directive;
  range: SourceRange;
  opening: SourceRange;
  body: Option<SourceRange>;
  closing: Option<SourceRange>;
};
type PfmProjection = {
  inline: readonly InlineSpan[];
  blocks: readonly BlockSpan[];
  directives: readonly DirectiveSpan[];
  protected: readonly SourceRange[];
  literal: readonly SourceRange[];
};
type NoteContext = { campaign: Campaign; path: NotePath };

declare function resolveNoteLink(context: NoteContext, destination: string): NoteLink;
declare function projectPfm(markdownLf: string, context: NoteContext): PfmProjection;
declare function readPfmProjection(state: EditorState): PfmProjection;
declare function formattedDecorations(
  state: EditorState,
  viewport: readonly SourceRange[],
): DecorationSet;

type EditorChange = { step: EditStep; selection: SourceSelection };
type PfmInlineAction = "strong" | "emphasis" | "inline-code" | "link";
type InlinePfm = { source: string; content: SourceRange };

declare function serializePfmInline(
  action: Exclude<PfmInlineAction, "link">,
  content: string,
): InlinePfm;
declare function serializePfmLink(label: string, destination: string): InlinePfm;

type ReadingInput = { kind: "pfm"; safeSource: string } | { kind: "literal"; text: string };
type NpcBlockContent =
  | { kind: "available"; heading: string; sampleStats: readonly string[] }
  | { kind: "unavailable"; message: string };

declare function prepareReading(markdownLf: string, projection: PfmProjection): ReadingInput;
declare function readNpcBlock(
  workspace: CampaignWorkspace,
  context: NoteContext,
  directive: Extract<Directive, { kind: "npc-stat-block" }>,
): Promise<NpcBlockContent>;
```

All ranges are half-open offsets in the LF-normalized, BOM-free CodeMirror document. A projection belongs to the source version that produced it. Selection-only transactions reuse it. The adapter checks for syntactically complete delimiters, and checks spans before asking CodeMirror to hide source. Container closers must be present in source outside child spans, with an appropriate colon count. In an incomplete container, leave the header visible and evaluate its body prose independently of the unclosed directive. Keep ambiguous spans literal when their decoration would hide source or give the caret an unreliable boundary. A parser error can degrade formatting to literal editing while the metadata guard continues to protect already recognized ranges.

Read strong as `*strong*` and emphasis as `_emphasis_`. CodeMirror decorations expose headings and readable inline formatting. The sample directives use decorations around their source-backed body lines, with an app-owned heading or summary widget. Keep body text in the document so ordinary typing, selection and undo work inside a callout or timeline. Reveal directive syntax when a selection intersects it so a user can edit a reference, label or delimiter. Use inert text for unsupported regions. Preserve #52 metadata hiding, selection projection, source-change capture and IME handling.

For #53, consume `readPfmProjection` for mark and list context and call the shared PFM serializers for generated inline formatting or links. Serializer content ranges are relative to the generated source. #53 converts clipboard representations to PFM and plans an `EditorChange` before dispatching it through the existing CodeMirror history and metadata guard. It retains explicit plain-text paste line endings and uses #52's generated-ending rule for rich content.

## Format and import

- Keep `.md` as the filename extension. A standalone `<!-- prep-vibe: pfm-v1 -->` line in the first nonblank position after recognized frontmatter identifies native PFM. Preserve the marker as hidden, protected source. The new-note feature can emit it at creation. Unmarked files present **Open as PFM** and **Import Obsidian Markdown** before editing. The choice applies to that open snapshot, and a first edit save persists the marker so subsequent opens go directly to PFM. Asterisks and the presence of Obsidian-specific syntax provide no authoritative format signal.
- On import, run `migrate_document` on LF-normalized body text. Keep recognized frontmatter intact, including a user-authored `layout` key. Protect existing HTML and closed Obsidian comments from the serializer using unique placeholders appropriate to their inline or block context, then verify every placeholder was restored exactly once and in source order. The migrator changed asterisks inside an unprotected Obsidian comment in the spike. Preserve the original protected comment source and hide it in both views. Recognize Obsidian comment delimiters in prose, outside fenced or inline code and other literal syntax. Leave escaped wikilinks and embeds readable as literal text. Keep an Obsidian callout as a blockquote with its marker and text, and show its migration notice. Surface a conversion failure before mounting an editor for partially converted content.
- Translate preparation into ordered, disjoint range edits against the disk snapshot. Treat existing frontmatter and comment spans as fixed anchors, and diff the intervening normalized text using code-point-safe offsets. Use the #52 ending policy for inserted line breaks. Retain the ending entries for matched line breaks and the Rust-owned BOM. A preparation may intentionally change Markdown syntax and spacing serialized by the converter. A marked PFM open bypasses preparation altogether.
- Mount CodeMirror directly from the prepared source and line-ending entries, with empty history. Keep preparation separate from the pending autosave queue until the first committed document edit. Submit the preparation followed by the editor edit steps in one batch based on the original disk revision. Undo and redo start at the prepared source. Opening, choosing a format, switching view and closing an untouched note issue zero saves. A failure retains the sent and queued changes in the existing blocked draft. On receipt, advance the revision and send additional edits in their existing order.
- Use the existing TypeScript `Snapshot`, `DraftChanges`, `RangeEdit` and `SaveReceipt` unchanged. The Rust `save_draft(store: &WorkspaceStore, draft: DraftChanges) -> Result<SaveReceipt, WorkspaceError>` still validates the workspace capability, revision, line endings and UTF-16 boundaries before atomic replacement. Both formats use the same Rust read and save commands. Staging and format choice live in the app.

## Rendering and effects

Use a CodeMirror state field to batch-parse on source edits with `parse_markdown_svelte`. Traverse via the published `Cursor` and `kind_to_string` entry points. Convert parse output to stable app types. Expose one projection to the adapter and the reader. The reader starts with the same live source and uses the projection to remove protected ranges from its render input and replace unsupported markup with escaped literals. Validate the resulting PFM tree against the allowed runtime node forms before mounting. On validation or parser failure show escaped source through a Svelte text binding. Campaign content has access only to the registered directive names and validated props. The renderer uses `mdsvex/Markdown.svelte` with local Svelte components and no compiler, external plugins, highlighting or math handlers.

Render author-written HTML as text and retain the metadata rules for comments. Bind links to inert label components and show image descriptions as text. Validate note targets against the current campaign catalog after decoding and normalizing path segments. Reject invalid escapes, path traversal outside the campaign, a scheme or authority, and platform-specific alternate separators. Decode before checking containment and catalog membership. An NPC directive may read a validated note via `selectNote` and the existing Rust capability. Missing entries and stale reads render the unavailable state. Asset loading stays inactive in this slice. Register only the three known directive shapes and use a registry with no inherited properties. Keep unknown and malformed directives literal in both views. Disable internal footnote navigation unless it can pass the same inert link policy.

Render print HTML from a future authorized snapshot through the same safe reader, directive data and app components. Svelte server rendering can emit static HTML using the registered components and resolved block props. A print-only CSS pass can make timelines fragment between list items and keep short NPC cards together. Issue #11 owns packet ordering, audience filtering, assets and pagination. [Existing fixed-page WebKit evidence](https://github.com/JohannesKlauss/prep-vibe/issues/60#issuecomment-7389723779)

```mermaid
flowchart TD
  A["selectNote() · read the disk snapshot"] --> B["detectNoteFormat()"]
  B -->|"Unmarked"| C["Choose the format to open"]
  B -->|"Marked PFM"| D["prepareNote()"]
  C --> D
  D -->|"Conversion failed"| E["Show error and retain the original snapshot"]
  D -->|"Ready"| F["mountNoteEditor() · initialize source and history"]
  F --> G["projectPfm()"]
  G --> H["formattedDecorations()"]
  G --> I["prepareReading()"]
  I -->|"Unsafe or unparseable"| J["Svelte text fallback"]
  I -->|"Validated"| K["Markdown.svelte · resolveNoteLink() / readNpcBlock()"]
  F -->|"First committed edit"| L["NoteDraft.append() · queue preparation, then editor step"]
  F -->|"Subsequent committed edit"| L2["NoteDraft.append() · queue editor step"]
  L --> M["NoteDraft.flush()"]
  L2 --> M
  M --> N["save_draft() · validate revision and atomically replace"]
  N -->|"Failed or conflicted"| O["Keep the live draft and queued steps"]
  N -->|"Saved"| P["Advance revision and continue autosave"]
```

## Implementation evidence

The production CodeMirror projection was exercised with 1,000 middle-of-note transactions after 250 warm-up changes, using 4,003 UTF-16 code units from the Glass Station fixtures. Median time was 0.327 ms and 95th percentile was 0.404 ms on an Apple M2 Max. The measurement includes the editor state update, source protection and decoration calculation. It excludes view paint and saving.

The candidate lockfile pins the reviewed versions. The repository's frozen install currently rejects the three mdsvex 1.2.0 packages. Local verification used the same published packages from the isolated spike. The draft PR is subject to the unchanged dependency policy.

## Verification plan and spike evidence

| Acceptance                                                         | Verification through the proposed test boundaries                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scene, formatting, links and three directives derive from one note | Open a fixture through the Notes Rail and check the canvas and Read view in Chromium and bundled WKWebView with no dev server or remote requests. Exercise missing NPC, unresolved and percent-encoded links, escaped HTML, and inert asset labels.                                                                                                                                                        |
| Source editing, offsets, incomplete forms and save/reopen          | Use normal editor typing and keyboard operations before and inside the callout. Include a reversed emoji selection, a missing closing delimiter and Unicode undo and redo. Use a BOM and mixed LF, CRLF and CR source. Compare whole-file bytes after each save and reopen, including the markers, protected text and untouched siblings. Time the app's mid-note input and projection in a typical scene. |
| Import and first-save semantics                                    | Open a disposable copy of Portability Exercise offline. Check emphasis, callout, comment, wikilink and fenced-code fallbacks. Compare original bytes through open and close, edit and save once, then reopen as marked PFM. Also open unmarked native `*Crew*` as PFM, and force a revision change before the first import save. Compare disk and draft and verify the existing blocked state.             |
| Shared interface and design                                        | Approve this design revision on #60, then run typechecking, focused files and the full suite. Record the bundled-app outcomes and review the implementation against the standards and issue before handoff to #53.                                                                                                                                                                                         |

The isolated spike used an Apple M2 Max, macOS 26.0.1 and Node 26.7.0. The parser and cursor-based span collection were timed after 250 warm-up calls. Times exclude browser decoration, paint and saving.

| Input                                                  | LF-normalized UTF-16 units | Samples |   Median | 95th percentile |
| ------------------------------------------------------ | -------------------------: | ------: | -------: | --------------: |
| Synthetic scene with three directives                  |                        565 |   1,000 | 0.009 ms |        0.018 ms |
| Converted Signal at Glass Station plus synthetic scene |                      3,888 |   1,000 | 0.025 ms |        0.053 ms |
| Larger input with repeated scenes                      |                     77,800 |     300 | 0.393 ms |        0.438 ms |

- Parser spans selected the expected raw PFM tokens. CRLF input produced the same ranges after normalization. A CodeMirror state transaction replaced a reversed emoji selection and shifted the following directive by one UTF-16 code unit. Undo restored the source and reversed selection, and Redo reapplied the source edit.
- Unfinished emphasis, link and code span produced plain prose. An unfinished leaf header produced an inline directive. An unclosed container reached EOF with a closed flag, consumed later prose and reported no parse error. Nested directives and colon text in code fences can resemble a container closer. These cases require an editing adapter even though the batch parse is fast for the sampled note sizes.
- A local Svelte server render showed the heading, PFM strong and emphasis, inline code, inert relative link labels and all three app-owned sample components. The NPC stats in that probe were fixture data. The renderer used the published runtime, and a middle change reset its stream generation.
- The migrator changed the fixture's CommonMark emphasis, preserved its encoded relative link and code-fenced wikilink, escaped prose wikilinks, and returned a manual migration note for the retained callout blockquote. Sending native `*Crew*` through migration produced `_Crew_`.
- A lockfile-only install using the unchanged repository policy rejected `mdsvex@1.2.0`, `@mdsvex/parse@1.2.0` and `@mdsvex/render@1.2.0` with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`.
- Baseline `svelte-check` reported zero errors and warnings. The focused note document file passed 8 tests, and the full Vitest suite passed 22 tests across the unit and Chromium Storybook projects.
- The spike covered the package APIs and CodeMirror state, and the verification plan above covers the production canvas, persisted file bytes, conflict path and bundled offline app.
