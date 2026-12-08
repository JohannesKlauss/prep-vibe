import { EditorView } from "@codemirror/view";
import { readPfmDocument } from "../editor/editor-pfm-state";
import {
  escapeMarkdownPunctuation,
  leadingTitle,
  markdownText,
  wikiLinkLabels,
} from "../../campaign/notes/note-document";
import type { PfmDocument, PfmProjection, SourceRange } from "../../authoring/pfm/pfm";

type Headline = {
  title: string;
  excerpt: () => string;
  bounds: () => { top: number; bottom: number };
  jump: () => void;
};

const jumpInset = 24;
const readerHeading = "[data-note-heading]";
const readerBlock = "[data-note-block]";

function compactText(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

function shortExcerpt(text: string) {
  return compactText(text).slice(0, 360);
}

function sourceExcerpt(
  visibleText: (from: number, to: number) => string,
  previews: PfmProjection["blockPreviews"],
  { fromUtf16: from, toUtf16: to }: SourceRange,
) {
  let start = from;
  let text = "";

  for (const block of previews) {
    const { range } = block;

    if (range.toUtf16 <= start) continue;

    if (range.fromUtf16 >= to) break;

    if (range.fromUtf16 >= start) {
      text += visibleText(start, range.fromUtf16);

      const title =
        "label" in block
          ? escapeMarkdownPunctuation(block.label)
          : visibleText(block.title.fromUtf16, block.title.toUtf16);

      // Start a paragraph with a space entity so punctuation in a title stays inline.
      text += `\n\n&#32;${title}\n\n`;
    }

    start = Math.min(range.toUtf16, to);
  }

  return shortExcerpt(markdownText(text + visibleText(start, to)));
}

function editorHeadlines(view: EditorView, { projection }: PfmDocument): Headline[] {
  const { state } = view;
  const { blocks, blockPreviews, protected: concealed } = projection;
  const headings = blocks.filter((block) => block.kind === "heading");

  function visibleText(from: number, to: number) {
    let start = from;
    let text = "";

    for (const { fromUtf16, toUtf16 } of concealed) {
      if (toUtf16 <= start) continue;

      if (fromUtf16 >= to) break;

      const hiddenStart = Math.max(start, fromUtf16);
      const hiddenEnd = Math.min(to, toUtf16);
      text +=
        state.sliceDoc(start, hiddenStart) +
        state.sliceDoc(hiddenStart, hiddenEnd).replace(/[^\n]/g, "");
      start = hiddenEnd;
    }

    return text + state.sliceDoc(start, to);
  }

  return headings.map(({ range, content }, index) => {
    const { fromUtf16: from, toUtf16: end } = range;
    const next = headings[index + 1]?.range.fromUtf16 ?? state.doc.length;

    const title =
      leadingTitle(visibleText(from, end)) ?? visibleText(content.fromUtf16, content.toUtf16);

    return {
      title: compactText(title) || "Untitled heading",
      excerpt: () => sourceExcerpt(visibleText, blockPreviews, { fromUtf16: end, toUtf16: next }),
      bounds: () => ({
        top: view.documentTop + view.lineBlockAt(from).top,
        bottom: view.documentTop + view.lineBlockAt(Math.max(from, content.toUtf16 - 1)).bottom,
      }),
      jump: () =>
        view.dispatch({
          effects: EditorView.scrollIntoView(from, { y: "start", yMargin: jumpInset }),
        }),
    };
  });
}

function readerExcerpt(article: Element, heading: HTMLElement, next?: HTMLElement) {
  const passage = article.ownerDocument.createRange();
  const enclosingBlock = heading.closest(`${readerBlock}:not(${readerBlock} *)`);
  passage.setStartAfter(enclosingBlock ?? heading);

  if (next) {
    passage.setEndBefore(next);
  } else {
    passage.setEnd(article, article.childNodes.length);
  }

  const content = passage.cloneContents();

  for (const block of content.querySelectorAll(readerBlock)) {
    const title =
      block.getAttribute("data-note-block-label") ??
      block.querySelector(":scope > h2")?.textContent;

    block.replaceWith(` ${title ?? ""} `);
  }

  for (const block of content.querySelectorAll("p, li, pre, blockquote, div, br")) {
    block.after(" ");
  }

  return shortExcerpt(wikiLinkLabels(content.textContent ?? ""));
}

function readerHeadlines(viewport: HTMLElement, article: Element): Headline[] {
  const headings = Array.from(article.querySelectorAll<HTMLElement>(readerHeading));

  return headings.map((heading, index) => ({
    title: compactText(heading.textContent ?? "") || "Untitled heading",
    excerpt: () => readerExcerpt(article, heading, headings[index + 1]),
    bounds: () => heading.getBoundingClientRect(),
    jump() {
      viewport.scrollTop +=
        heading.getBoundingClientRect().top - viewport.getBoundingClientRect().top - jumpInset;
    },
  }));
}

function measureHeadlines(headings: readonly Headline[], viewport: HTMLElement) {
  const { top } = viewport.getBoundingClientRect();
  const { scrollTop, scrollHeight, clientHeight } = viewport;
  const bottom = top + clientHeight;
  const inView = new Set<number>();
  let current = 0;

  for (const [index, headline] of headings.entries()) {
    const bounds = headline.bounds();

    if (bounds.top < bottom && bounds.bottom > top) {
      inView.add(index);
    }

    if (bounds.top <= top + jumpInset + 2) {
      current = index;
    }
  }

  if (scrollTop > 0 && scrollHeight - clientHeight - scrollTop <= 1) {
    current = Math.max(0, headings.length - 1);
  }

  return { current, inView };
}

export type VisibleHeadlines = {
  headings: readonly Headline[];
  inView: ReadonlySet<number>;
  current: number;
  jump: (index: number) => void;
};

type PublishHeadlines = (result: VisibleHeadlines) => void;

export type WatchHeadlines = (publish: PublishHeadlines) => (() => void) | undefined;

export function observeHeadlines(
  source: { editor: EditorView } | { reader: HTMLElement },
  publish: PublishHeadlines,
) {
  const editor = "editor" in source ? source.editor : undefined;
  const viewport = "editor" in source ? source.editor.scrollDOM : source.reader;
  const content = editor?.contentDOM ?? viewport.firstElementChild;

  if (!content) {
    return;
  }

  let frame = 0;
  let changed = true;
  let editorDoc: PfmDocument | undefined;
  let headings: Headline[] = [];
  let landing: { index: number; scrollTop?: number } | undefined;

  const measure = () => {
    frame = 0;
    const document = editor && readPfmDocument(editor.state);

    if (editor ? editorDoc !== document : changed) {
      headings =
        editor && document ? editorHeadlines(editor, document) : readerHeadlines(viewport, content);
      editorDoc = document;
      landing = undefined;
    }

    changed = false;
    const { current, inView } = measureHeadlines(headings, viewport);

    publish({
      headings,
      inView,
      current: jumpedHeading(viewport.scrollTop, inView) ?? current,
      jump,
    });
  };

  function jumpedHeading(scrollTop: number, inView: ReadonlySet<number>) {
    if (landing?.scrollTop !== undefined && Math.abs(landing.scrollTop - scrollTop) > 1) {
      landing = undefined;
    }

    // Keep an explicit jump current even when the last headings cannot reach the top.
    if (landing && inView.has(landing.index)) {
      landing.scrollTop = scrollTop;

      return landing.index;
    }
  }

  function schedule() {
    if (!frame) {
      frame = requestAnimationFrame(measure);
    }
  }

  function jump(index: number) {
    landing = { index };
    headings[index]?.jump();
    schedule();
  }

  const mutations = new MutationObserver(() => {
    changed = true;
    schedule();
  });

  const resize = new ResizeObserver(schedule);

  mutations.observe(content, { subtree: true, childList: true, characterData: true });
  resize.observe(content);
  resize.observe(viewport);
  viewport.addEventListener("scroll", schedule, { passive: true });
  schedule();

  return () => {
    viewport.removeEventListener("scroll", schedule);
    mutations.disconnect();
    resize.disconnect();
    cancelAnimationFrame(frame);
  };
}
