import type { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { readPfmProjection } from "./editor-pfm-state";
import { leadingTitle, noteExcerpt } from "./note-document";

type Headline = {
  title: string;
  excerpt: () => string;
  bounds: () => { top: number; bottom: number };
  jump: () => void;
};

const jumpInset = 24;
const readerHeading = "[data-note-heading]";

function editorHeadlines(view: EditorView): Headline[] {
  const { state } = view;
  const { blocks, protected: concealed } = readPfmProjection(state);
  const headings = blocks.filter((block) => block.kind === "heading");

  return headings.map(({ range, content }, index) => {
    const { fromUtf16: from, toUtf16: end } = range;
    const next = headings[index + 1]?.range.fromUtf16 ?? state.doc.length;

    return {
      title:
        leadingTitle(state.sliceDoc(from, end)) ||
        state.sliceDoc(content.fromUtf16, content.toUtf16).trim() ||
        "Untitled heading",
      excerpt() {
        let start = end;
        let text = "";

        for (const { fromUtf16, toUtf16 } of concealed) {
          if (toUtf16 <= start) continue;

          if (fromUtf16 >= next) break;

          text += state.sliceDoc(start, Math.max(start, fromUtf16)) + " ";
          start = Math.min(next, toUtf16);
        }

        return noteExcerpt(text + state.sliceDoc(start, next));
      },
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
  passage.setStartAfter(heading);

  if (next) {
    passage.setEndBefore(next);
  } else {
    passage.setEnd(article, article.childNodes.length);
  }

  const content = passage.cloneContents();

  for (const block of content.querySelectorAll("p, li, pre, blockquote, div, br")) {
    block.after(" ");
  }

  return (content.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 360);
}

function readerHeadlines(viewport: HTMLElement, article: Element): Headline[] {
  const headings = Array.from(article.querySelectorAll<HTMLElement>(readerHeading));

  return headings.map((heading, index) => ({
    title: heading.textContent?.trim() || "Untitled heading",
    excerpt: () => readerExcerpt(article, heading, headings[index + 1]),
    bounds: () => heading.getBoundingClientRect(),
    jump() {
      viewport.scrollTop +=
        heading.getBoundingClientRect().top - viewport.getBoundingClientRect().top - jumpInset;
    },
  }));
}

export type VisibleHeadlines = {
  headings: readonly Headline[];
  inView: ReadonlySet<number>;
};

export function observeHeadlines(
  editor: EditorView | undefined,
  reader: HTMLElement | undefined,
  publish: (result: VisibleHeadlines) => void,
) {
  const viewport = editor?.scrollDOM ?? reader;
  const content = editor?.contentDOM ?? reader?.firstElementChild;

  if (!viewport || !content) {
    return;
  }

  let frame = 0;
  let changed = true;
  let editorDoc: Text | undefined;
  let headings: Headline[] = [];

  const measure = () => {
    frame = 0;

    if (editor ? editorDoc !== editor.state.doc : changed) {
      headings = editor ? editorHeadlines(editor) : readerHeadlines(viewport, content);
      editorDoc = editor?.state.doc;
    }

    changed = false;
    const { top } = viewport.getBoundingClientRect();
    const bottom = top + viewport.clientHeight;
    const inView = new Set<number>();

    for (const [index, headline] of headings.entries()) {
      const bounds = headline.bounds();

      if (bounds.top < bottom && bounds.bottom > top) {
        inView.add(index);
      }
    }

    publish({ headings, inView });
  };

  function schedule() {
    if (!frame) {
      frame = requestAnimationFrame(measure);
    }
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
