import pdfmake from "pdfmake/build/pdfmake";
import roboto from "pdfmake/build/vfs_fonts";
import * as v from "valibot";
import emoji from "./fonts/NotoEmoji.ttf?inline";
import monospace from "./fonts/SourceCodePro-Regular.ttf?inline";
import serif from "./fonts/SourceSerif4-Regular.ttf?inline";
import serifBold from "./fonts/SourceSerif4-Bold.ttf?inline";
import serifItalic from "./fonts/SourceSerif4-It.ttf?inline";
import serifBoldItalic from "./fonts/SourceSerif4-BoldIt.ttf?inline";

const faces = {
  "NotoEmoji.ttf": emoji,
  "SourceCodePro-Regular.ttf": monospace,
  "SourceSerif4-Regular.ttf": serif,
  "SourceSerif4-Bold.ttf": serifBold,
  "SourceSerif4-It.ttf": serifItalic,
  "SourceSerif4-BoldIt.ttf": serifBoldItalic,
};

pdfmake.addVirtualFileSystem(roboto);

pdfmake.addVirtualFileSystem(
  Object.fromEntries(
    Object.entries(faces).map(([name, asset]) => [name, asset.slice(asset.indexOf(",") + 1)]),
  ),
);

pdfmake.addFonts({
  SourceSerif: {
    normal: "SourceSerif4-Regular.ttf",
    bold: "SourceSerif4-Bold.ttf",
    italics: "SourceSerif4-It.ttf",
    bolditalics: "SourceSerif4-BoldIt.ttf",
  },
  Emoji: {
    normal: "NotoEmoji.ttf",
    bold: "NotoEmoji.ttf",
    italics: "NotoEmoji.ttf",
    bolditalics: "NotoEmoji.ttf",
  },
  Code: {
    normal: "SourceCodePro-Regular.ttf",
    bold: "SourceCodePro-Regular.ttf",
    italics: "SourceCodePro-Regular.ttf",
    bolditalics: "SourceCodePro-Regular.ttf",
  },
});

export { pdfmake };

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (v.is(v.string(), reader.result)) resolve(reader.result);
      else reject(new Error("The packet font could not be decoded."));
    };

    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function cjkFontData() {
  if (import.meta.env.SSR) {
    return (await import("./fonts/NotoSansCJKsc-Regular.woff2?inline")).default;
  }

  const { default: asset } = await import("./fonts/NotoSansCJKsc-Regular.woff2?url");
  const response = await fetch(asset);

  if (!response.ok) throw new Error("The packet font could not be loaded.");

  return dataUrl(await response.blob());
}

let cjkFont: Promise<void> | undefined;

export function registerCjkFont() {
  cjkFont ??= cjkFontData()
    .then((asset) => {
      const name = "NotoSansCJKsc-Regular.woff2";
      pdfmake.addVirtualFileSystem({ [name]: asset.slice(asset.indexOf(",") + 1) });
      pdfmake.addFonts({ CJK: { normal: name, bold: name, italics: name, bolditalics: name } });
    })
    .catch((failure) => {
      cjkFont = undefined;
      throw failure;
    });

  return cjkFont;
}
