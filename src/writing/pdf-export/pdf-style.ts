import type {
  Content,
  ContentCanvas,
  ContentTable,
  ContentText,
  CustomTableLayout,
  Size,
  Style,
  TableCell,
} from "pdfmake/interfaces";

export const packetMargin = 44;
export const packetWidth = 595.28 - 2 * packetMargin;

export const ink = "#22252a";
export const muted = "#4d5862";
export const linkInk = "#285476";
export const divider = "#c7cdd2";

export const bodyStyle = {
  font: "SourceSerif",
  fontSize: 11.5,
  color: ink,
  lineHeight: 1.17,
} satisfies Style;

export const sansStyle = { font: "Roboto", fontSize: 10.5, lineHeight: 1.16 } satisfies Style;

type PdfTextStyle = Omit<ContentText, "text">;

export type PdfText = PdfTextStyle & { text: string };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const hasEmoji = /\p{Emoji_Presentation}|\uFE0F|\u20E3/u;

const cjkScript =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\uff01-\uffef]/u;

export function usesCjk(value: string) {
  return cjkScript.test(value);
}

function segmentFont(segment: string): "Emoji" | "CJK" | undefined {
  if (hasEmoji.test(segment)) return "Emoji";

  if (usesCjk(segment)) return "CJK";
}

function fontRuns(value: string) {
  if (!hasEmoji.test(value) && !usesCjk(value)) return [{ text: value, font: undefined }];

  const runs: { text: string; font?: "Emoji" | "CJK" }[] = [];

  for (const { segment } of graphemes.segment(value)) {
    const font = segmentFont(segment);
    const prior = runs.at(-1);
    const text = font === "Emoji" ? segment.replaceAll("\uFE0F", "") : segment;

    if (prior && prior.font === font) prior.text += text;
    else runs.push({ text, font });
  }

  return runs;
}

export function pdfText(value: string, style: PdfTextStyle = {}): PdfText[] {
  return fontRuns(value).map(({ text, font }) => ({
    ...style,
    text,
    font: font ?? style.font,
  }));
}

export function heading(text: PdfText[], size: number): ContentText {
  return {
    text,
    font: "Roboto",
    bold: true,
    fontSize: size,
    lineHeight: 1.08,
    wordBreak: "break-all",
    margin: [0, 7, 0, 5],
  };
}

export function rule(width: number): ContentCanvas {
  return {
    canvas: [{ type: "line", x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.6, lineColor: divider }],
    margin: [0, 5, 0, 6],
  };
}

type CardKind =
  | "read-aloud"
  | "stat-sheet"
  | "info-box"
  | "callout"
  | "warning"
  | "timeline"
  | "embed";

const cardStyles: Record<
  CardKind,
  { fill: string; rail?: string; italics?: boolean; font?: string }
> = {
  "read-aloud": { fill: "#eef1f3", italics: true },
  "stat-sheet": { fill: "#f0eee9", font: "Roboto" },
  "info-box": { fill: "#eef2f4", font: "Roboto" },
  callout: { fill: "#eef4f7", rail: "#80939e" },
  warning: { fill: "#faf0e3", rail: "#a25c29" },
  timeline: { fill: "#f3f1ed", rail: "#80939e" },
  embed: { fill: "#eff2f4" },
};

function cardPadding(width: number) {
  return width >= 180 ? 12 : 3;
}

export function insetWidth(width: number) {
  return Math.max(48, width - cardPadding(width) * 2 - 2);
}

export function card(
  kind: CardKind,
  title: PdfText[],
  body: Content[],
  width: number,
): ContentTable {
  const { fill, rail, italics, font } = cardStyles[kind];

  const layout: CustomTableLayout = {
    hLineWidth: () => 0,
    vLineWidth: (line) => (rail && line === 0 ? 1.5 : 0),
    vLineColor: () => rail ?? divider,
    paddingLeft: () => cardPadding(width),
    paddingRight: () => cardPadding(width),
    paddingTop: () => 8,
    paddingBottom: () => 5,
    fillColor: () => fill,
  };

  return {
    layout,
    table: {
      widths: ["*"],
      body: [
        [
          {
            stack: [
              { ...heading(title, 12), margin: [0, 0, 0, 5] },
              {
                stack: body,
                italics,
                font,
              },
            ],
          },
        ],
      ],
    },
    margin: [0, 4, 0, 7],
  };
}

export const tableLayout: CustomTableLayout = {
  hLineWidth: (line) => (line === 0 ? 0.8 : 0.4),
  hLineColor: () => divider,
  vLineWidth: () => 0,
  paddingLeft: () => 5,
  paddingRight: () => 5,
  paddingTop: () => 4,
  paddingBottom: () => 4,
  fillColor: (row, node) => (row < (node.table.headerRows ?? 0) ? "#e9edf0" : null),
};

export function dataTable(body: TableCell[][], widths: Size[], headerRows: number): ContentTable {
  return {
    table: { body, widths, headerRows, keepWithHeaderRows: 1 },
    layout: tableLayout,
    margin: [0, 3, 0, 7],
  };
}
