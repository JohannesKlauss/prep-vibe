import { EditorView } from "@codemirror/view";
import { readPfmDocument } from "../editor/editor-pfm-state";
import { textInRange } from "../../authoring/pfm/pfm-text";
import type { PfmDocument, SourceRange } from "../../authoring/pfm/pfm";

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

function directiveTitle(passages: ReturnType<PfmDocument["readPassages"]>, block: SourceRange) {
  return (
    passages.find(
      ({ range }) => range.fromUtf16 === block.fromUtf16 && range.toUtf16 === block.toUtf16,
    )?.text ?? ""
  );
}

function sourceExcerpt(document: PfmDocument, { fromUtf16: from, toUtf16: to }: SourceRange) {
  const passages = document.readPassages();
  let start = from;
  const text: string[] = [];

  for (const block of document.projection.blockPreviews) {
    const { range } = block;

    if (range.toUtf16 <= start) continue;

    if (range.fromUtf16 >= to) break;

    if (range.fromUtf16 >= start) {
      text.push(textInRange(passages, { fromUtf16: start, toUtf16: range.fromUtf16 }));
      text.push("label" in block ? block.label : directiveTitle(passages, range));
    }

    start = Math.min(range.toUtf16, to);
  }

  text.push(textInRange(passages, { fromUtf16: start, toUtf16: to }));

  return shortExcerpt(text.join(" "));
}

function editorHeadlines(view: EditorView, document: PfmDocument): Headline[] {
  const { state } = view;
  const headings = document.projection.blocks.filter((block) => block.kind === "heading");

  return headings.map(({ range, content }, index) => {
    const { fromUtf16: from, toUtf16: end } = range;
    const next = headings[index + 1]?.range.fromUtf16 ?? state.doc.length;
    const title = textInRange(document.readPassages(), range);

    return {
      title: title || "Untitled heading",
      excerpt: () => sourceExcerpt(document, { fromUtf16: end, toUtf16: next }),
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

  return shortExcerpt(content.textContent ?? "");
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
  let stickyTitle: string | undefined;

  for (const [index, headline] of headings.entries()) {
    const bounds = headline.bounds();

    if (bounds.top < bottom && bounds.bottom > top) {
      inView.add(index);
    }

    if (bounds.top <= top + jumpInset + 2) {
      current = index;
    }

    if (bounds.top < top) {
      stickyTitle = headline.title;
    }
  }

  if (scrollTop > 0 && scrollHeight - clientHeight - scrollTop <= 1) {
    current = Math.max(0, headings.length - 1);
  }

  return { current, inView, stickyTitle };
}

export type VisibleHeadlines = {
  headings: readonly Headline[];
  inView: ReadonlySet<number>;
  current: number;
  stickyTitle?: string;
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
    const { current, inView, stickyTitle } = measureHeadlines(headings, viewport);

    publish({
      headings,
      inView,
      current: jumpedHeading(viewport.scrollTop, inView) ?? current,
      stickyTitle,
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
