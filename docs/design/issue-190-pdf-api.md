# Campaign PDF types and API

[Issue #190](https://github.com/JohannesKlauss/prep-vibe/issues/190) gives the GM a way to copy a PDF into an open campaign and read it alongside notes. The campaign root owns the files. The writing screen owns one tab strip. The active PDF pane owns the renderer. The approved Thumbnails layout and its controls come from version 12. [Approved prototype](https://app.paradev.com/page/190-pdf-viewer-variants-1p86ni)

## Domain rule

A PDF reference identifies one exact, visible, regular filename in the active campaign root. Import and rename cannot overwrite an existing root entry. A confirmed rename changes that reference while preserving the open tab ID, order, and active selection. Confirmation of a deletion removes that PDF and uses the existing adjacent-tab selection. Markdown notes and PDFs with the same display title remain distinct.

Start with a fast-check property over mixed layouts built through `planOpen`. Generate up to eight tabs, arbitrary active selection, a source PDF that can be active, inactive, or closed, and an unused destination. Apply the confirmed rename. Assert that tab IDs, order, active selection, and all unrelated references are identical. Reopening the destination must select the rekeyed tab without adding a tab when the source was open. Restore the serialized layout against the renamed catalog and verify the destination resolves. A receipt for an old workspace must return the current campaign and layout unchanged. Exercise duplicate-name rules against native commands, where the Unicode comparison and filesystem effects live.

## Workspace contract

`Campaign.pdfs` is a required `readonly PdfEntry[]` in the open result. `listPdfs` repeats the same shallow scan after an unconfirmed mutation. Rust enumerates root entries without parsing documents. It excludes symlinks, directories, hidden names, and names that cannot pass the wire codec. Preexisting regular PDFs with valid names appear on reopen. A read or parser failure appears in the viewer when the user opens a file.

Use a Valibot brand for `PdfFilename` and a validated Rust newtype. A name has a nonblank stem, an ASCII case-insensitive `.pdf` suffix, and one visible UTF-8 path component. Reject path separators, colons, controls, lone surrogates, and hidden stems. Keep the exact spelling from disk as identity. Derive the display title by removing the final extension. Parse rename input as a title with an optional `.pdf`, trim it, and preserve the source extension spelling when constructing the destination.

```ts
import type { Result } from "@praha/byethrow"
import * as v from "valibot"
import type { NotePath, WorkspaceHandle } from "../../src/workspace/campaign-workspace"
import type { TabId } from "../../src/writing/note-tabs/tab-transitions"

export const pdfFilename = v.pipe(
	v.string(),
	v.check((name) =>
		/\.pdf$/i.test(name) &&
		name.slice(0, -4).trim().length > 0 &&
		!name.startsWith(".") &&
		!/[/\\:\p{Cc}\uD800-\uDFFF]/u.test(name)
	),
	v.brand("PdfFilename"),
)
export type PdfFilename = v.InferOutput<typeof pdfFilename>
export type PdfEntry = Readonly<{ name: PdfFilename }>
export type PdfTarget = Readonly<{ workspace: WorkspaceHandle; name: PdfFilename }>
export type PdfMove = Readonly<{ from: PdfFilename; to: PdfFilename }>
export type PdfRename = Readonly<{ workspace: WorkspaceHandle; move: PdfMove }>
export type PdfImport = PdfTarget & Readonly<{ bytes: ArrayBuffer }>

export type PdfChange =
	| (PdfTarget & { kind: "imported" })
	| (PdfRename & { kind: "renamed" })
	| (PdfTarget & { kind: "deleted" })

export type PdfError =
	| { kind: "name-taken"; name: PdfFilename; message: string }
	| { kind: "invalid-request" | "stale-workspace" | "pdf-unavailable"; message: string }
	| { kind: "invalid-pdf" | "too-large" | "read-failed" | "write-failed"; message: string }

export type PdfMutationError = PdfError | { kind: "unconfirmed"; message: string }
type MutationResult<K extends PdfChange["kind"]> = Result.ResultAsync<
	Extract<PdfChange, { kind: K }>,
	PdfMutationError
>

export interface CampaignPdfStore {
	listPdfs(workspace: WorkspaceHandle): Result.ResultAsync<readonly PdfEntry[], PdfError>
	importPdf(input: PdfImport): MutationResult<"imported">
	readPdf(target: PdfTarget): Result.ResultAsync<ArrayBuffer, PdfError>
	renamePdf(input: PdfRename): MutationResult<"renamed">
	deletePdf(target: PdfTarget): MutationResult<"deleted">
}

export type DocumentRef =
	| Readonly<{ kind: "note"; path: NotePath }>
	| Readonly<{ kind: "pdf"; name: PdfFilename }>
export type DocumentTab = Readonly<{ id: TabId; document: DocumentRef }>
export type DocumentTabState = Readonly<{
	tabs: readonly DocumentTab[]
	active?: TabId
}>
export type DocumentTabLayout = Readonly<{
	tabs: readonly DocumentRef[]
	active?: DocumentRef
}>

export declare function rekeyPdfTab(state: DocumentTabState, move: PdfMove): DocumentTabState
```

Derive the wire receipt types from Valibot schemas in the implementation. Compose `CampaignPdfStore` into `CampaignWorkspace` alongside `NoteImageStore`. Update the strict catalog codec in [`workspace-protocol.ts`](../../src/workspace/workspace-protocol.ts) in the same change as the native catalog. Update injected fixtures and browser adapters at their boundary.

| Tauri command | Input | Rust success type |
| --- | --- | --- |
| `list_pdfs` | `WorkspaceHandle` | `Vec<PdfEntry>` |
| `import_pdf` | Raw `Request` body, `x-workspace`, percent-encoded `x-pdf-name` | `PdfImported` |
| `read_pdf` | `PdfTarget` | `tauri::ipc::Response` with raw bytes |
| `rename_pdf` | `PdfRename` | `PdfRenamed` |
| `delete_pdf` | `PdfTarget` | `PdfDeleted` |

`src/workspace/tauri-campaign-pdfs.ts` owns IPC and parses replies. Each mutation receipt echoes its workspace and exact source when applicable. Validate the returned destination against the requested spelling using NFC equivalence so filesystem normalization can change the spelling without changing the intended name. The catalog uses the exact returned spelling. Follow the raw request and response pattern in [`tauri-note-images.ts`](../../src/workspace/tauri-note-images.ts). [Tauri binary commands](https://v2.tauri.app/develop/calling-rust/)

### Native file effects

Rust resolves `PdfTarget` against the requested `ActiveWorkspace` and its `Dir` capability. Validate the workspace handle before accessing a file. Require an exact enumerated regular-file source and reject symlinks. Use the existing `fold_filename` for destination occupancy across all root entries, including directories and symlinks. Two preexisting entries on a case-sensitive volume can share a folded name. Each still has its own exact reference. [`workspace.rs`](../../src-tauri/src/workspace.rs) · [`open.rs`](../../src-tauri/src/workspace/open.rs)

- **Import.** Check the byte limit before allocations where possible and again in Rust. Check a PDF header in a bounded prefix. Write and sync a hidden temporary file on the same volume, then publish with `rename_exclusive`. Clean up the staging file if the import fails. Campaign scans leave hidden files alone, including any staging file left after a crash. The source remains untouched, and a duplicate returns `name-taken` even if the bytes match. [`file_move.rs`](../../src-tauri/src/workspace/file_move.rs)
- **Read.** Open the verified regular file under the workspace guard. Read from that file with a bounded reader off the UI thread. Return raw bytes. A surviving file read can complete after a switch, and the viewer discards the old result.
- **Rename.** An exact same-name request succeeds as a no-op. Use exclusive rename for other names and return the spelling observed after the move. Try the existing move primitive for a case-only rename, as the note rename tests do. Prove the result on the supported campaign volume before selecting any fallback. A failed spelling-only move keeps the source visible. [`Note rename tests`](../../src-tauri/src/workspace/rename/tests.rs)
- **Delete.** Confirm the exact PDF in the UI and move one verified root file to macOS Trash. Reuse the Foundation Trash operation at the file boundary. PDF deletion has no backlink edits, note journal, or in-app Restore. [`Note Trash integration`](../../src-tauri/src/workspace/deletion/trash.rs)

A known mutation failure keeps the catalog and tabs. A lost, invalid, or ambiguous reply may follow a completed effect. Report `unconfirmed` and refresh the scoped catalog before accepting another PDF mutation. Keep references that still exist and close missing ones using normal tab selection. Rekey a rename only from a confirmed receipt. If the app exits after the file move and before saving the new tab reference, reopening finds the PDF under its new name and prunes the stale tab. A separate recovery journal would add durable state just to recover that open tab.

## Drop and navigation

Use one DOM capture handler at the writing screen boundary. The existing editor claims file drops before the window fallback, and native drag-and-drop is disabled. Read actual dropped filenames during `drop`, since drag metadata can omit names and MIME types. Claim PDF-containing drops before CodeMirror and let image-only drops continue to the editor. Accept PDF candidates in mixed batches and report skipped files. A PDF dropped without an open campaign leaves the app in place and prompts the user to open a campaign folder. [`main.ts`](../../src/main.ts) · [`editor-image-drop.ts`](../../src/writing/editor/editor-image-drop.ts) · [`tauri.conf.json`](../../src-tauri/tauri.conf.json) · [DOM file drop behavior](https://developer.mozilla.org/en-US/docs/Web/API/HTML_Drag_and_Drop_API/File_drag_and_drop)

Capture `WorkspaceHandle` when dropping. For each file in order, parse the name, check size, and ask a short-lived PDF.js task to open a copy of the exact bytes that will be sent to Rust. PDF.js can transfer the buffer into its worker. Release the preflight task before invoking the import. The approved prototype rejects unreadable and password-required imports, so a failed preflight publishes nothing. Render failures on individual later pages still belong to the viewer. Keep successful files if a later file fails. [PDF.js loading inputs](https://github.com/mozilla/pdf.js/blob/v6.5.438/src/display/api.js)

Serialize PDF mutations within the screen for the captured campaign. Recheck the handle before each native effect and after each await that could publish UI state. When a switch starts, stop queued imports and suppress auto-open. A native mutation already in flight can finish in its original root. Apply its receipt only while the matching handle is current. Apply a confirmed rename or delete to the latest tab state, since the user can navigate while the command runs.

```ts
// Representative calls from the writing screen.
const target = { workspace: campaign.workspace, name: entry.name }
const pdfTab = { kind: "pdf", name: entry.name } satisfies DocumentRef

await openDocument(pdfTab, "append")
await applyPdfResult(await workspace.renamePdf({
	workspace: target.workspace,
	move: { from: target.name, to: validatedDestination },
}))
```

Use the existing tab planner for append, replace, deduplication, and the eight-tab cap. `activateTab` dispatches by document kind. Retiring a note goes through its current save-or-recover gate. Retiring a PDF has no draft work. Use the existing transition comparison before committing after an await. Opening a PDF row appends or activates its existing tab. After a successful drop batch, try to open the last imported PDF once if the user still owns the navigation request. If draft settlement blocks the open, the copied PDF remains available in the rail.

Keep `EditingSession`, note search, Go, and source actions keyed by `NotePath`. The current editing session is absent for an active PDF. Only note branches call note draft, editor, link, and focus routines. The shared tab bar receives filename-derived labels and the usual `TabId` actions. Make the empty-campaign guard consider both catalogs so a PDF-only campaign has a rail. Mount the active PDF inside the document panel and use the existing tab shortcuts and adjacent-tab fallback. [`tab-transitions.ts`](../../src/writing/note-tabs/tab-transitions.ts) · [`writing-tabs.ts`](../../src/writing/writing-tabs.ts) · [`WritingLayout.svelte`](../../src/writing/WritingLayout.svelte)

Decode the existing `{ tabs: [{ path }], active: path, pendingMove? }` format as note references. Save the mixed layout in `documents` and `activeDocument` with `version: 2` under the same `CampaignKey`. Keep `tabs`, `active`, and `pendingMove` readable by earlier versions. Preserve recovery of pending note moves and restrict it to the note kind. Restore exact references against both catalogs and retain the current fallback for a missing active tab. Save a confirmed PDF rename or deletion with the new layout. [`tab-layout.ts`](../../src/writing/note-tabs/tab-layout.ts)

## Viewer lifetime

Each open PDF tab retains only `{ page, zoom }` in memory. Keep the cursor on rename and tab switches. Discard it on close, delete, campaign change, or replacement. The existing replace transition can reuse the same `TabId` for a different document, so use the retired document to invalidate that slot's cursor. Restored tabs start at page 1 and fit width.

```ts
const pageNumber = v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.brand("PageNumber"))
const pdfZoom = v.pipe(v.number(), v.minValue(0.5), v.maxValue(2.5), v.brand("PdfZoom"))
type PageNumber = v.InferOutput<typeof pageNumber>
type PdfZoom = v.InferOutput<typeof pdfZoom>

export type PdfPosition = Readonly<{ page: PageNumber; zoom: PdfZoom }>
export type PdfViewerFailure =
	| "unavailable" | "too-large" | "unreadable" | "password-required" | "render-failed"
export type PdfViewerState =
	| { kind: "loading" }
	| { kind: "ready"; pageCount: PageNumber; position: PdfPosition }
	| { kind: "failed"; reason: PdfViewerFailure }
export type PdfViewIntent =
	| { kind: "step"; delta: -1 | 1 }
	| { kind: "jump"; page: PageNumber }
	| { kind: "zoom"; scale: PdfZoom }

export declare function updatePdfPosition(
	ready: Extract<PdfViewerState, { kind: "ready" }>,
	intent: PdfViewIntent,
): PdfPosition

interface PdfDocument {
	readonly pageCount: PageNumber
	renderPage(input: {
		page: PageNumber
		canvas: HTMLCanvasElement
		cssWidth: number
		pixelRatio: number
		signal: AbortSignal
	}): Result.ResultAsync<void, "cancelled" | "render-failed">
}

export declare function loadPdf(bytes: ArrayBuffer): {
	ready: Result.ResultAsync<PdfDocument, "cancelled" | "unreadable" | "password-required">
	dispose(): Promise<void>
}
```

Page and zoom intents are pure. Reject malformed input at the control and clamp page to the loaded document. Use one viewer loader at a time. Its scope includes the active tab and workspace. Reopen on confirmed rename using the new name and resume the cursor. Invalidate the scope before cancellation and check it before applying bytes, errors, or canvas results. Cancel superseded render tasks, destroy the loading task even when it is still pending, and release canvas buffers. Coalesce successive activations while a prior binary read is pending so rapid switching cannot queue a full-file allocation for every tab.

Keep PDF.js objects inside a lazy viewer adapter with a same-version, locally bundled worker. Use one main-page render and a bounded thumbnail queue near the visible window. Cap canvas pixel allocation independently of CSS zoom. Keep loading and render failures local to the panel, with Retry and Close. The focused viewer handles plain Left and Right Arrow without intercepting text controls or the tab list. The Thumbnails layout owns alignment, hover and focus visibility, and persistent touch visibility. Keep page position in the toolbar. [PDF.js rendering guidance](https://github.com/mozilla/pdf.js/wiki/Frequently-Asked-Questions#i-want-to-render-all-100-pages-in-a-document-at-a-high-resolution-is-it-a-good-idea)

## Verification before implementation sign-off

1. Run the mixed-tab property and a saved-layout case with a pending note move. Cover replacement with a reused `TabId`, a PDF-only campaign, and an old workspace completing after a new one opens.
2. Exercise an occupied name at the real native command boundary. Drop a PDF whose name folds to an existing `Écho.pdf`. Assert `name-taken`, byte-for-byte preservation of the existing file, and no extra catalog entry or tab. Cover a symlink, a stale handle, a failed publish, and a failed Trash move. Check the actual filename after a case-only rename on a supported volume.
3. In the bundled Tart VM, Finder-drop a PDF over the editor and then drop an image into the same editor. Confirm the root copy and note-image placement, PDF-only reopen, focus and Arrow keys, thumbnail alignment during zoom, rename with the tab and cursor retained, and deletion with tab fallback. Use a malformed or locked PDF to confirm no file appears. Exercise switching campaigns and tabs during delayed import and render.
4. Open representative large, image-heavy and non-Latin modules in the bundle. Verify worker and local font, CMap, and codec asset loading under the app CSP. Set the whole-file limit from that run, using 128 MiB as a trial ceiling. If IPC is the limiting factor, use staged or chunked transfer. If full-document memory is the limiting factor, change the reader to expose bounded positional reads to PDF.js. Both changes fit behind the workspace and viewer boundary without changing catalog or tab types.

## Arena record

Three independent Codex agents wrote and checked their designs in separate temporary directories. The runner list exposed one vendor, so the parent scored the candidates without a cross-vendor judge. Each criterion scores up to two points.

| Criterion | Candidate 1 | Candidate 2 | Candidate 3 |
| --- | --- | --- | --- |
| Campaign persistence and authority | 2 | 2 | 2 |
| Shared tabs and note compatibility | 2 | 2 | 2 |
| Drop and mutation contract | 2 | 1 | 1 |
| Viewer lifetime and approved behavior | 2 | 2 | 2 |
| Call sites and verification | 2 | 2 | 2 |

All three designs use exact campaign-root filenames, one tagged tab layout, and one live renderer. Candidate 1 supplies the base because its drop workflow rejects unreadable imports as the prototype does. Candidates 2 and 3 allow signature-valid but unreadable files into the root and leave opening to the user. The synthesis keeps Candidate 2's tagged receipts and trial ceiling. It keeps Candidate 3's extension preservation and positional-read option if the bundle needs it. A parallel tab strip duplicates ordering and shortcuts. A persistent attachment ID creates a second source of identity. PDFKit introduces a native view boundary into the approved webview layout.

Model the Domain puts note and PDF references in a tagged union. Type System Discipline brands filenames independently of Markdown paths. Boundary Discipline confines file authority and binary transport to the workspace adapter and renderer objects to the viewer. The Laziness Protocol reuses tab transitions and existing binary IPC. Separate Before Serializing Shared State gives each candidate its own output directory. Prove It Works drives the duplicate-name case through native commands and uses Finder drops in the bundled app for end-to-end proof.

The TypeScript sketches passed `tsc` against the real workspace and tab types. A scratch fast-check run exercised the proposed filename schema with valid Unicode names and invalid separators and controls. The local prototype built and passed its browser verifier for viewer layouts, tab handoff, PDF drop, failure and duplicate handling, rename, delete, and compact rail.

## Implementation evidence

The frontend suite passed 420 unit tests and 93 browser stories. The full native check passed 78 Rust tests and 70 bundled WKWebView scenarios. The final focused native run verified malformed-file rejection, folded filename collisions, byte-preserving import and rename, tab and cursor retention, the Trash action, PDF-only campaigns, and existing image drops. It also imported and rendered a padded fixture at the 128 MiB transfer limit. A separate guest pointer test dragged the fixture from Finder into the bundled WKWebView, verified the trusted drop event, and compared the campaign copy with the source bytes. The browser build also loaded bundled Japanese CMaps and the JPEG 2000 fallback decoder.
