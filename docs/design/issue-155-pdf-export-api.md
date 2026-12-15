# A4 packet export for issue #155

The GM assembles a packet from campaign notes, reviews its pages, and saves the PDF they reviewed. The printed packet should look like Prep Vibe on paper. Read Aloud keeps its shaded inset and italic prose. Random Table keeps its title, aligned roll values, and outcomes in a table that can continue across pages. [Issue #155 and the approved workflow](https://github.com/JohannesKlauss/prep-vibe/issues/155)

Use the browser build of pdfmake with direct TypeScript document definitions. Give each custom PFM directive a print layout grounded in the production reader. Render searchable text and vector decoration on A4. Use the existing PDF.js path for preview. Keep the approved modal workflow and put the renderer behind one `renderPacket` function.

## Export plan

The plan is an ordered forest of distinct `NotePath` values. A note in the root list starts on a new sheet. Its attached children follow its body in depth-first order. A move changes sibling order. Detach moves the entire branch into the root list. Exclude removes exactly the selected branch. A standalone note remains included even when the note that discovered it is excluded. The plan owns the export title and each title's H1–H6 level.

Start with a fast-check property over ordered link graphs that include duplicate edges and cycles, and a separate campaign parent forest. Compare discovery with a breadth-first oracle and assert each reachable note appears once. Group the result, detach a descendant, reorder its siblings, and exclude the ancestor. Assert that the detached subtree and unrelated roots survive with unique paths and unchanged heading levels. Exercise the same detach at the export boundary with a Room whose printed page reference changes.

- Use `linkedNotePaths` for resolved note links in authored order. Enqueue each path once, starting with the active note. Consume the queue in breadth-first order. An embed or image can load a dependency without adding another note to the packet. [Link bindings](../../src/writing/navigation/note-connections.ts)
- Group using `buildNoteHierarchy().placementFor`. Attach a node if its resolved campaign parent is also proposed. Unresolved and cyclic placements become roots. Preserve discovery rank within each resulting sibling list. [Campaign hierarchy](../../src/campaign/note-parents/note-hierarchy.ts)
- Search across the campaign catalog. Append a newly added note to its included parent's children, or to the roots if the parent is absent. Adding a parent later preserves placements already visible in the session. Adding an included note keeps one occurrence. Reopening derives a fresh plan from the active note and current links.
- Use the active note's title as the default packet title. Initialize title levels by depth from H1 through H6, capped at H6. A move or detach preserves the chosen level. The app supplies title defaults from the approved modal when specified there.

## Type and effect boundaries

The writing screen owns the session and calls the packet workflow. Capture open note source before asynchronous reads. Use `CampaignWorkspace.readNote` for other notes. Cache each successfully loaded `PfmDocument` by path for that session so discovery and rendering use the same source. Resolve assets and embedded content against that cache. Reopening refreshes the source inputs. Keep unreadable linked notes in the outline and continue visiting readable siblings. A preview reports the path if an included note still cannot be read. Retrying incomplete discovery adds newly reachable notes and preserves the edited title, placements, heading levels, and exclusions. Malformed PFM follows the reader's literal fallback. [Live-first source reads](../../src/authoring/embeds/embed-workspace.ts) · [Workspace types](../../src/workspace/campaign-workspace.ts)

```ts
import type { Result } from "@praha/byethrow"
import type { PfmDocument } from "../../src/authoring/pfm/pfm"
import type { Campaign, NoteImageRef, NoteImageStore, NotePath, WorkspaceHandle } from "../../src/workspace/campaign-workspace"

type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6

type PacketNote = Readonly<{
	path: NotePath
	level: HeadingLevel
	children: readonly PacketNote[]
}>

declare class PacketPlan {
	private constructor()
	private readonly nominal: true
	readonly workspace: WorkspaceHandle
	readonly title: string
	readonly roots: readonly PacketNote[]
}

type PacketEdit =
	| { kind: "set-title"; title: string }
	| { kind: "set-level"; path: NotePath; level: HeadingLevel }
	| { kind: "add"; path: NotePath }
	| { kind: "move"; path: NotePath; before?: NotePath }
	| { kind: "detach"; path: NotePath; beforeRoot?: NotePath }
	| { kind: "exclude"; path: NotePath }

type PacketSource = Readonly<{ title: string; document: PfmDocument }>
type PacketWarning = Readonly<{
	path: NotePath
	kind: "image-unavailable" | "embed-unavailable"
	message: string
}>
type PacketArtifact = Readonly<{
	suggestedFilename: string
	pdf: Blob
	warnings: readonly PacketWarning[]
}>

type PacketReadError =
	| { kind: "note-unreadable"; path: NotePath; message: string }
	| { kind: "cancelled" }
type PacketEditError = {
	kind: "note-unavailable" | "invalid-placement"
	path: NotePath
}
type PacketRenderError =
	| PacketReadError
	| { kind: "empty-packet" | "missing-title" }
	| { kind: "layout-failed" | "reference-failed"; message: string }
type PacketSaveError = {
	kind: "invalid-request" | "invalid-pdf" | "too-large" | "campaign-destination" | "write-failed" | "unconfirmed"
	message: string
}

type PacketPreview =
	| { kind: "pending"; request: symbol }
	| { kind: "ready"; request: symbol; artifact: PacketArtifact }
	| { kind: "failed"; request: symbol; error: PacketRenderError }

type ReadPacketNote = (path: NotePath) => Result.ResultAsync<PacketSource, PacketReadError>
type PacketReads = Readonly<{
	workspace: WorkspaceHandle
	readNote: ReadPacketNote
	readImage(image: NoteImageRef): ReturnType<NoteImageStore["readNoteImage"]>
}>

declare function openPacket(
	active: NotePath,
	campaign: Campaign,
	reads: PacketReads,
	signal: AbortSignal,
): Result.ResultAsync<{ plan: PacketPlan; unavailable: readonly NotePath[] }, PacketReadError>

declare function createPacketPlan(
	campaign: Campaign,
	title: string,
	discovered: readonly NotePath[],
): PacketPlan

declare function editPacket(
	plan: PacketPlan,
	edit: PacketEdit,
): Result.Result<PacketPlan, PacketEditError>

declare function renderPacket(
	plan: PacketPlan,
	reads: PacketReads,
	signal: AbortSignal,
): Result.ResultAsync<PacketArtifact, PacketRenderError>

declare function saveExportPdf(
	artifact: Pick<PacketArtifact, "suggestedFilename" | "pdf">,
): Result.ResultAsync<"saved" | "cancelled", PacketSaveError>
```

The reducer validates the target and sibling scope. An absent `before` appends inside the same sibling list. An empty plan can exist while editing. Rendering requires a nonempty forest and a nonblank packet title. Create a fresh request identity for every generation. Only the matching request can set the session to `ready`.

Keep the feature under `src/writing/pdf-export/`. Put forest construction and edits in `packet-plan.ts`, discovery and input preparation in `packet-sources.ts`, and pagination and block layouts in `packet-pdfmake.ts` and `pdf-blocks.ts`. Preparation resolves local images, embeds, and NPC display data before layout. A private prepared packet uses the plan, the parsed notes, and resolved assets. The renderer reads frozen inputs. The dialog owns the current generation, preview task, and Save action. It reuses the app's Bits UI dialog conventions and the existing PDF canvas. [shadcn-svelte component catalog](https://www.shadcn-svelte.com/docs/components) · [Existing PDF dialogs](../../src/writing/pdfs/PdfDialogs.svelte)

## Print layouts

Add a read-only traversal over the PFM cursor and typed regions already owned by `projectPfm`. The current `projection.blocks` contains editor heading and list positions. The cursor and regions cover the full document, including the actual `Directive`, link bindings, literals, and nested Markdown. Dispatch once with an exhaustive switch over `Directive.kind`. Pass the validated `RandomTable` or `ReferenceBlock` into its layout function. Keep pdfmake's `Content` and `TDocumentDefinitions` in the adapter. [PFM document](../../src/authoring/pfm/pfm.ts) · [Cursor and regions](../../src/authoring/pfm/pfm-content-regions.ts) · [Directive types](../../src/authoring/pfm/pfm-tree.ts)

| Block | PDF layout |
| --- | --- |
| Read Aloud | Retain the reader's inset, tinted panel, distinct sans-serif label, and italic serif body. Render rich label markup and wrap unbroken tokens within the panel. Keep the title with the first body fragment. Preserve links, lists, and paragraphs inside the panel. |
| Random Table | Keep the name, die, exact roll values including d66, and outcome text. Convert the authored column-major grid to paired roll/outcome cells, using the authored group count where the A4 width keeps outcomes readable. Use fewer groups when space requires it. Repeat the title and column headings across page breaks. Use a bounded repeated caption for an unusually long title and print the complete title before the table. Give each continued outcome its roll number and a continuation marker. Wrap unbroken tokens within the available width. Render an unfinished table with the reader's literal treatment. |
| Stat Sheet and Info Box | Retain the padded panel, compact sans-serif fields, and label/value hierarchy. Keep authored Markdown that follows the structured fields inside the panel. Use the author's compact stat grouping and tabular digits where they fit. Reuse the reader's Stat Sheet title rule and Markdown body fallback. |
| Callout and Timeline | Retain the warning or info border and the Timeline wrapper. Preserve the authored content and order. |
| Note Embed and NPC Stat Block | Keep the card, captions, and available summary or passage. Use the existing embed resolver and its depth and cycle rules. Resolve content in its source note's context. Preserve the reader's unavailable states. NPC stat rendering uses the shared reader data contract, which currently has sample stats. Treat actual NPC data as a change to that shared projection. |
| Markdown and assets | Preserve body headings, paragraphs, emphasis, links, lists, static checkboxes, quotes, code, rules, ordinary tables, and local images with alt fallback. Split wide tables into column groups and let oversized headers flow. Keep images in headings and link image labels to included note destinations. Reuse the writing view's distinction between the note title and authored body. Render literal fallbacks with protected metadata excluded. |

Use white paper, dark ink, and light versions of the existing fills and rules. Match the reader's type hierarchy, inset geometry, field alignment, and whitespace before tuning colors. Use the production components as the side-by-side reference. Share semantic presentation values or row grouping when both paths use the same value. The renderer owns print dimensions and explicit line and table breaks. Embed Source Serif 4 for prose, Roboto for titles and labels, Source Code Pro for code, and Noto Emoji for emoji. Load Noto Sans CJK from the local bundle only when a packet needs CJK glyphs. For images, embed PNG/JPEG and normalize other supported local formats to a static image before layout. [Reader and block mappings](../../src/writing/reader/NoteReader.svelte) · [Read Aloud and card styles](../../src/ui/station-dark.css) · [Random Table view](../../src/authoring/random-tables/RandomTableView.svelte) · [Font notices](../../public/licenses/pdf-export/) · [pdfmake fonts](https://pdfmake.github.io/docs/0.3/fonts/custom-fonts-client-side/vfs/) · [pdfmake images](https://pdfmake.github.io/docs/0.3/document-definition-object/images/)

## Pagination, links, and save

1. Use pdfmake's A4 page size and reserve margins for the repeating export title and rule and the numbered footer. Break before every root title after the first. Attach the destination ID to the actual heading, once per included `NotePath`. Keep attached titles with the first content where possible, and let long cards, lists, and tables flow. [pdfmake headers and footers](https://pdfmake.github.io/docs/0.3/document-definition-object/headers-footers/) · [pdfmake tables](https://pdfmake.github.io/docs/0.3/document-definition-object/tables/)
2. Resolve a note link against packet membership by path. Preserve the visible label, and append `(p. N)` for included targets. Make the label link to the title destination in the PDF. An outside or unresolved target retains its label. References inside embedded passages and rich blocks follow the same rule. Ordinary URLs follow the reader's allowed schemes if retained as PDF links.
3. Generate literal suffixes from the PDF's named destinations. Read the resulting page map with PDF.js and regenerate when a referenced title moves. Publish output only when every emitted reference agrees with its destination in that output. Reject PDFs whose extracted text contains missing glyphs. Bound retries and show a preview error if pagination fails to settle. The stock `pageReference` can print `00000` after a line wrap even when the clickable destination is correct. Exercise a wrapped reference and a 9-to-10 page transition. [pdfmake page references](https://github.com/bpampuch/pdfmake/blob/master/examples/pageReference.js) · [Placeholder implementation](https://github.com/bpampuch/pdfmake/blob/0.3.16/src/DocPreprocessor.js)
4. Publish one immutable PDF Blob. Open a dialog-owned PDF.js task using `artifact.pdf.arrayBuffer()`, which gives its worker a disposable copy. Reuse `loadPdf` and `PdfCanvas`. The tab viewer's `showPdf` holds a global queue until its current document closes. Cancel or discard superseded generations and dispose their preview tasks. Enable Save once the current generation has a displayable preview. Bind the suggested filename to that artifact. [PDF loader](../../src/writing/pdf-viewer/pdf-document.ts) · [Canvas](../../src/writing/pdf-viewer/PdfCanvas.svelte) · [Viewer task lifetime](../../src/writing/pdf-viewer/pdf-viewer-load.ts)
5. Add a dedicated Rust `save_export_pdf` command with raw PDF bytes and a validated suggested basename. The native Save panel owns the destination and overwrite confirmation. The active campaign root belongs to the PDF library. Choose another folder or a campaign subfolder for exports. Stage the complete bytes beside the chosen target and publish after the write succeeds. Sync the destination directory before acknowledging the save. Report a directory sync failure as an unconfirmed save and leave the preview available for retry. Saving reads the existing Blob and runs zero render passes. [Binary IPC precedent](../../src-tauri/src/pdf_commands.rs) · [Tauri raw command bodies](https://v2.tauri.app/develop/calling-rust/)

## Arena decision

The comparison used visual fidelity, supported block coverage, A4 flow and final references, exact preview/save bytes, and the cost of running inside the bundled macOS app.

| Candidate | Fidelity and block coverage | Pagination and references | Preview, save, and runtime |
| --- | --- | --- | --- |
| Direct PFM to pdfmake | Recreates the reader's card and table layouts by directive. Needs explicit print font and style mapping. | Issue spike and arena probe passed A4, repeated headers, and title-based references. Stock suffix spacing is visible. | Generates PDF bytes directly in the webview. One renderer dependency and a dedicated native save command. |
| Shared Svelte views, Paged.js, AppKit print | Shares markup, current CSS, and macOS fonts. Random Table needs a breakable print view. | Paged.js supports page boxes and target counters. The AppKit path must prove a one-to-one mapping from composed pages to physical A4 sheets. | Can return print bytes for PDF.js preview. Adds a dedicated native WKWebView and a print job. [Paged.js cross-references](https://pagedjs.org/en/documentation/-cross-references/) · [Apple print operation](https://developer.apple.com/documentation/webkit/wkwebview/printoperation(with:)) |
| Shared Svelte views, Paged.js, per-page WebKit capture | Same CSS fidelity. Needs static table markup for fragmentation. | `WKPDFConfiguration.rect` captures a rectangle. Requires proof for A4 geometry and table continuation, plus reassembly of captured pages and handling of link destinations. | Can preview the assembled bytes. Adds per-page native capture and PDFKit assembly. [Apple capture configuration](https://developer.apple.com/documentation/webkit/wkpdfconfiguration) · [PDFKit page assembly](https://developer.apple.com/documentation/pdfkit/pdfdocument/insert(_:at:)) |

Candidate 1 is the base. Its paginator already has evidence on the issue's hardest requirements. Candidate 2 contributed the production visual comparison and the separation between reader presentation and live controls. Candidate 3 contributed the split-capable table and the page-digit boundary check. All three used one ordered forest and one authoritative PDF artifact. Three agents wrote isolated sketches with the inherited model. The parent compared them and ran the PDF probes. No alternate-vendor judge was available.

Add the browser build of pdfmake 0.3.x on demand, with 0.3.16 as the probe version. Confirm the eligible version against the repo's dependency policy and WKWebView before pinning. Use `@types/pdfmake` for the document definition and keep any declarations for 0.3 browser methods local to the adapter. Reuse Svelte, mdsvex/PFM, PDF.js, Byethrow, Valibot, fast-check, and the existing Tauri dialog and tempfile crates. Svelte's experimental custom renderer and `@svelte-pdf/renderer` both require PDF-specific views. The issue's custom-renderer trial ultimately used pdfmake. The react-pdf trial produced internal links and left printed page numbers unresolved. [pdfmake types](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/pdfmake) · [Svelte custom renderer docs](https://svelte.dev/docs/svelte/custom-renderers) · [Issue renderer investigation](https://github.com/JohannesKlauss/prep-vibe/issues/155)

## Verification

The regression tests generate actual PDF bytes and use PDF.js to inspect page dimensions, printed references, named destinations, and rendered text. The fixtures cover a Room moving after detach, a reference changing from page 9 to page 10, an excluded target, rich labels, fields followed by Markdown, emoji and CJK text, and a d100 table nested inside a Read Aloud card. They also exercise unbroken tokens, an oversized table title, and the roll labels on continued outcomes. [Renderer tests](../../src/writing/pdf-export/packet-pdfmake.test.ts)

The bundled WKWebView scenario opens Export PDF in an offline Glass Station fixture and verifies that the attached Room gets the expected page reference. It detaches the Room, holds the new preview while Save is disabled, then checks the updated reference and all 100 outcomes. The scenario cancels once, saves through the native test destination, and compares the written file byte for byte with the reviewed preview. The normal app uses the system Save panel to choose that destination. [Native export test](../../test/native/campaign-pdf-export.mjs)

Model the Domain gives the plan one forest for placement and inclusion. Type System Discipline reuses the validated PFM union and `NotePath`. Boundary Discipline puts source and file effects outside the reducer. Experience First sets production-reader fidelity as the visual test. Prove It Works checks the emitted pages and saved bytes.
