# Writing commands and clipboard

[Issue #53](https://github.com/JohannesKlauss/prep-vibe/issues/53) uses the source transactions landed for [#52](https://github.com/JohannesKlauss/prep-vibe/pull/59) and the approved [PFM projection and serializers](pfm-editor-renderer.md) landed for #60. CodeMirror keeps the LF-normalized, BOM-free UTF-16 document, selection and history. CodeMirror's wrapped-line and Mac movement bindings continue to operate on that same document.

The Format menu offers Heading, Paragraph, Bold, Italic and Inline Code. Heading applies a level-two ATX heading and Paragraph removes a recognized heading prefix. The inline commands use PFM `*strong*`, `_emphasis_` and backtick delimiters. A command retains the selection's direction. Enter continues a list item or exits an empty item. Tab and Shift-Tab move a list item and its nested content by one level. Outside a list, Tab remains available for focus navigation. Formatting leaves unsupported structures editable in source.

Paste decodes the available clipboard flavors in the browser. The HTML adapter walks an inert template and emits PFM for headings, paragraphs, lists, emphasis, links and inline code. Unsupported formatting contributes its visible text. The planner uses plain text when rich conversion produces no text. Paste as Plain Text reads the system's plain flavor via the native Edit menu and bypasses conversion and URL linking. A single web URL applied to an inline selection uses that text as the label and leaves the caret after the link. At the caret or across paragraphs, it inserts the URL as text.

```ts
type SourceSelection = { anchor: number; head: number };
type EditorChange = { step: EditStep; selection: SourceSelection };
type EditorCommandError = "protected-metadata";
type EditorPlan = Result<Option<EditorChange>, EditorCommandError>;
type ClipboardInput = { plain: Option<string>; html: Option<string> };
```

`planFormatting` reads the PFM projection for markup and list ranges. `planPaste` receives the optional flavors and calls the browser HTML adapter when needed. Both planners check the shared metadata guard and produce ordered edits and a resulting selection. Explicit plain-paste endings are carried into the step. Generated breaks use the nearest surviving ending, favoring the preceding ending on ties. The Format menu and editor key bindings use the same planners. The native menu delivers formatting actions or the requested plain clipboard string to the writing screen. It exposes no clipboard read command to the webview.

```mermaid
flowchart TD
  A["Format menu or editor key"] --> B["planFormatting()"]
  C["Clipboard event or Paste as Plain Text"] --> D["planPaste()"]
  D --> H["convertClipboardHtml() for rich paste"]
  B --> E["dispatchEditorChange()"]
  D --> E
  B -->|"Hidden metadata"| N["Retain selection and show the blocked-edit notice"]
  D -->|"Hidden metadata"| N
  E --> F["One CodeMirror history transaction"]
  F --> G["Update PFM decorations and enqueue autosave"]
  G --> I["Rust validates the revision and writes the source"]
```

Chromium exercises a retained backward selection through the writing screen. The bundled WKWebView cases exercise Unicode movement, formatting adjacent to a directive, list commands, rich and plain paste, URL linking, undo and redo, and whole-file byte comparison through autosave and reopen. The ordinary macOS bundle is used for the native keyboard and system clipboard walkthrough.
