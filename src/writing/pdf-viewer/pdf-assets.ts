import { readFileSync, readdirSync } from "node:fs";
import type { Plugin } from "vite";

const assetFiles = {
  cmaps: /^(LICENSE|.*\.bcmap)$/,
  standard_fonts: /^(LICENSE_.*|.*\.(pfb|ttf))$/,
  wasm: /^(LICENSE_.*|(?:jbig2|openjpeg)_nowasm_fallback\.js)$/,
};

export function pdfAssets(): Plugin {
  return {
    name: "prep-vibe-pdf-assets",
    apply: "build",
    buildStart() {
      const pdfPackage = new URL("../../../node_modules/pdfjs-dist/", import.meta.url);

      for (const [directory, include] of Object.entries(assetFiles)) {
        const source = new URL(`${directory}/`, pdfPackage);

        for (const filename of readdirSync(source)) {
          if (!include.test(filename)) continue;

          this.emitFile({
            type: "asset",
            fileName: `pdfjs/${directory}/${filename}`,
            source: readFileSync(new URL(filename, source)),
          });
        }
      }
    },
  };
}
