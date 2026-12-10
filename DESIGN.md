---
name: Prep Vibe
description: A native Mac writing workspace with campaign-specific reading settings.
colors:
  desktop: "#141317"
  chrome: "#1c1b20"
  rail: "#1e1d23"
  canvas: "#242329"
  elevated: "#2d2b33"
  ink: "#efedf1"
  secondary: "#b5afb9"
  shortcut-idle: "#949297"
  divider: "#49454f"
  hover: "#2b2930"
  selection: "#3c3547"
  accent: "#c6b7d8"
  focus: "#d2c2e5"
  danger: "#ffc0af"
  warning: "#f0c888"
  warning-surface: "#372b25"
  primary-ink: "#141317"
  day-desktop: "#dfdbe3"
  day-chrome: "#efecef"
  day-rail: "#eeebf0"
  day-canvas: "#f7f5f8"
  day-elevated: "#fdfbfd"
  day-ink: "#2b2730"
  day-secondary: "#61596a"
  day-shortcut-idle: "#726f76"
  day-divider: "#ada5b5"
  day-hover: "#e2dfe5"
  day-selection: "#e8e0ef"
  day-accent: "#655077"
  day-focus: "#73598b"
  day-danger: "#8e301f"
  day-warning: "#734818"
  day-warning-surface: "#fff0d9"
  day-primary-ink: "#ffffff"
  amber-accent: "#f5d296"
  amber-focus: "#f4c77e"
  day-amber-accent: "#734617"
  day-amber-focus: "#754610"
typography:
  title:
    fontFamily: '"Avenir Next", Avenir, sans-serif'
    fontSize: "36px"
    fontWeight: 500
    lineHeight: 1.17
    letterSpacing: "-0.032em"
  title-compact:
    fontSize: "30px"
  section:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.012em"
  subsection:
    fontFamily: '"Avenir Next", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
    fontSize: "16px"
    fontWeight: 650
    lineHeight: 1.18
    letterSpacing: "-0.025em"
  sheet-title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.28
    letterSpacing: "-0.016em"
  body:
    fontFamily: 'Charter, "Bitstream Charter", Georgia, serif'
    fontSize: "18px"
    lineHeight: 1.57
  body-large:
    fontSize: "21px"
  body-system:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
  chrome:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
    fontSize: "13px"
  label:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
    fontSize: "11px"
  shortcut-key:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif'
    fontSize: "11px"
    fontWeight: 600
  source:
    fontFamily: '"SF Mono", Menlo, monospace'
    fontSize: "14px"
    lineHeight: 1.6
  inline-code:
    fontFamily: '"SF Mono", Menlo, monospace'
    fontSize: "0.78em"
rounded:
  inline-code: "4px"
  control: "5px"
  option: "6px"
  menu: "8px"
  panel: "8px"
spacing:
  gap: "8px"
  footer-inset: "20px"
  sheet-inset: "24px"
  editor-top: "40px"
  editor-gutter: "48px"
  editor-gutter-medium: "48px"
  editor-gutter-compact: "32px"
  rail-width: "224px"
  rail-width-medium: "200px"
components:
  primary-button:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.primary-ink}"
    typography: "{typography.chrome}"
    rounded: "{rounded.control}"
    padding: "6px 11px"
  secondary-button:
    textColor: "{colors.ink}"
    typography: "{typography.chrome}"
    rounded: "{rounded.control}"
    padding: "6px 11px"
  lookup-field:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    rounded: "{rounded.option}"
    height: "30px"
    padding: "5px 8px"
  notes-rail:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.ink}"
    typography: "{typography.chrome}"
    width: "{spacing.rail-width}"
    padding: "68px 12px 44px"
  link-picker:
    backgroundColor: "{colors.elevated}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    width: "364px"
    padding: "12px"
  link-preview:
    backgroundColor: "{colors.elevated}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    width: "364px"
    padding: "12px"
  shortcut-footer:
    textColor: "{colors.shortcut-idle}"
    typography: "{typography.label}"
    height: "24px"
    padding: "2px 0"
  document-sheet:
    backgroundColor: "{colors.elevated}"
    textColor: "{colors.ink}"
    rounded: "0 0 10px 10px"
    width: "648px"
    padding: "{spacing.sheet-inset}"
---

# Design System · Prep Vibe

## Overview

### Industrial science fiction

Prep Vibe is a native Mac workspace for drafting and using linked campaign notes. Matte charcoal and faint violet give the writing window a quiet, continuous surface. The prose, caret, and active context lead the screen.

The GM approved the r4 editor composition, palette, and typography for milestone-one macOS implementation on December 2, 2026. [Approved design review](https://github.com/JohannesKlauss/prep-vibe/blob/0cff9a5b769f0ebe6d26f33640d55b3f1d138aa6/docs/design/milestone-one/README.md) · [Interaction handoff](https://github.com/JohannesKlauss/prep-vibe/blob/0cff9a5b769f0ebe6d26f33640d55b3f1d138aa6/docs/design/milestone-one/interaction.md)

- A continuous writing canvas with a compact notes rail
- Campaign-specific palette, accent, prose face, and size
- Context at the caret and keyboard hints at the window edge

## Colors

### Accent

Faint violet marks links, the editor caret, keyboard focus, and primary actions. Signal Amber provides an alternate accent. Both presets support the two accents. A muted violet fill marks the current note and active picker option.

### Status

Use an error tint and dashed underline for unresolved links. Use a warning tint and dotted underline for ambiguous links. Mark save failures in the notice above the footer and give the GM an explicit retry. Keep warning and danger assignments stable when the chosen accent changes.

### Neutrals

Station Dark uses a full-height charcoal rail beside an ink-dark writing canvas. The title area shares the canvas color. Off-white carries prose and soft gray-violet carries secondary labels. Station Daylight uses the same roles on light gray-violet surfaces. The GM can choose either palette for the campaign’s lighting and select a distinct accent for interaction cues.

## Typography

- **Note title and headings.** Use Avenir Next Medium at 36 px for the note title and 30 px for Markdown H1. Use SF Pro Semibold for H2 through H6 at 21, 18, 16, 14, and 13 px. Apply the same Markdown scale in writing and reading mode. Use SF Pro Semibold at 20 pt for sheet titles.
- **Chrome and shortcuts.** SF Pro is the native system face for menus, controls, note rows, and labels. Keep shortcut keys and their labels at 11 pt. Give keys semibold weight and the main ink color. Use secondary ink for their labels.
- **Prose.** Start with 18 pt Charter and offer 21 pt for reading across the table. Offer SF Pro under **System sans**. Keep the prose left aligned with 1.57 line height and a moderate measure that adapts to the face, size, and available width.
- **Code.** Use SF Mono for Markdown source (14 pt with 1.6 line height) and inline code (0.78 em). Use the canvas tone for source and a subtle tinted fill around inline code.

### Basis for the reading defaults

Charter gives campaign prose a book-like texture and a clear visual identity beside SF Pro controls. In a controlled study that varied serif size, reading speed stayed similar across conditions. Offer the serif and system faces as reading preferences. [Arditi and Cho, *Serifs and font legibility*](https://pmc.ncbi.nlm.nih.gov/articles/PMC4612630/)

An eye-tracking study on Wikipedia found benefits from larger text in its test conditions. A separate screen-reading study found a medium line length effective at normal and fast reading speeds. Use those findings to inform the two body sizes and a moderate measure capped at 620 pt in the full window. The chosen face, size, and window width determine the displayed measure. Station Dark and Station Daylight let the GM choose an appearance for the room. [Rello, Pielot, and Marcos, *Make It Big!*](https://pielot.org/pubs/Rello2016-Fontsize.pdf) · [Dyson and Haselgrove, *The influence of reading speed and line length on the effectiveness of reading from screen*](https://www.sciencedirect.com/science/article/pii/S1071581901904586)

## Layout

Use one independently scrolling editor with centered, left-aligned prose alongside a full-height rail. Use a 224 pt rail and 48 pt side gutters in the wide window. Below 1200 pt, use a 200 pt rail. Below 840 pt, hide the rail by default, reveal it as an overlay from its toggle, and use 32 pt canvas gutters. At 520 pt, use a 30 pt title and 16 pt gutters. Preserve each shortcut and its label as one unit.

Anchor a conflict sheet to the document window directly below its title bar. Center it horizontally, with a flush top edge and rounded bottom corners. Use a maximum width of 648 pt, with 24 pt side clearance and content insets. Keep both versions side by side, with the note path above and equal-weight decision buttons below. Let the buttons wrap as space narrows. Use the system menu bar, window controls, folder chooser, and document sheet in macOS.

## Elevation & Depth

Use the tone difference between the notes rail and the canvas to define the split. Carry the canvas background through the title area and past the corner shortcuts. Reserve the shared ambient shadow for menus, popovers, dialogs, and the overlaid rail. Preserve the editor position through appearance changes and contextual actions.

## Shapes

Use small radii for controls (4–6 pt), 8 pt for transient surfaces, and 11 pt for the window. The conflict sheet attaches below the title bar with square top corners and 10 pt lower corners.

## Components

### Controls and navigation

- **Buttons.** Keep routine commands in compact controls and menus. Use an accent fill for a clear primary action such as Apply and an outlined action for peer choices. Give hover a tonal fill or a brighter primary fill.
- **Notes rail.** Place a 30 pt inline search field above folder groups and single-line note titles with ellipsis. Use a recessed fill for the field and tint it on keyboard focus. Use main ink, tinted selection, and slightly stronger weight for the current note. Keep the sidebar toggle available when the rail overlays the canvas.
- **Lookup field.** Set the field into the elevated panel with a canvas fill and tint it on keyboard focus. Show titles and muted paths in the scrollable results. Keep the query active when results are empty.

### Context at the caret

- **Link picker.** Anchor the result list beside the insertion point. Flip above when the lower edge is tight, clamp within the editor, and scroll results inside the picker. Keep keyboard input in the editor and announce the active option. Mark the active option with a tinted fill.
- **Popover alignment.** Align headings, row labels, secondary text, and shortcut hints on one leading edge. Extend row highlights into the padding on both sides, as in the notes rail.
- **Link preview.** Use the same elevated surface with the linked title, optional type, and brief excerpt. Anchor it to the originating link and keep the writing position stable on dismissal.
- **Focus.** Use a background fill for keyboard-focused controls and active picker options. Underline the focused note tab or rail row to distinguish it from selection. Use the accent caret or visible selection in the editor. Distinguish unresolved and ambiguous links through underline style and status color.

### Footer and recovery

- **Shortcut hints.** Float the 11 pt hints at the bottom right of the canvas. Keep them muted at rest and brighten them to the main ink color on hover. Keep Settings at the bottom left and give active picker commands priority.
- **Save failure.** Keep the failure notice above the shortcut footer while the draft is pending. Pair the explanation with **Retry** and preserve focus.
- **Conflict sheet.** Label both versions by source and show the note path with the decision. Give the two choices equal weight with initial focus on the sheet heading.

## Do's and Don'ts

- **Do** keep the writing canvas centered, with adjustable prose type and campaign-specific appearance.
- **Do** use the accent for interaction and the shared elevated surface for contextual controls.
- **Do** preserve the active note, selection, and scroll through appearance changes.
- **Don't** use decorative interface motifs or borrowed franchise marks.
- **Don't** add persistent action rows when menus, the contextual footer, and caret-level controls already expose the commands.
