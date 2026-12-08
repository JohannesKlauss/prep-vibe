import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { cleanCandidate, command, state } from "./worktree.mjs";

function checkScreenshot(path) {
  const size = command("sips", ["-g", "pixelWidth", "-g", "pixelHeight", path]);
  if (
    !/pixelWidth: [1-9]\d*/.test(size) ||
    !/pixelHeight: [1-9]\d*/.test(size)
  ) {
    throw new Error("The screenshot could not be decoded.");
  }
}

function checkVideo(path) {
  const codec = command("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=codec_name",
    "-of",
    "csv=p=0",
    path,
  ]);
  if (!codec) throw new Error("The clip has no video stream.");
}

const visualFormats = new Map([
  [".png", checkScreenshot],
  [".jpg", checkScreenshot],
  [".jpeg", checkScreenshot],
  [".mp4", checkVideo],
  [".mov", checkVideo],
]);

function checkFormat(path, mode) {
  const extension = extname(path).toLowerCase();
  if (mode === "text" && extension === ".txt") return;
  const check = mode === "visual" && visualFormats.get(extension);
  if (!check)
    throw new Error(
      "Use PNG, JPEG, MP4, or MOV for visual evidence or TXT for command output.",
    );
  check(path);
}

export function evidence({ mode, path, scenario }, head) {
  cleanCandidate(head);
  const local = realpathSync(resolve(path));
  if (dirname(local) !== realpathSync(state))
    throw new Error("Store evidence directly under .deliver-pr/.");
  const bytes = readFileSync(local);
  if (!bytes.length || !scenario.trim())
    throw new Error("Evidence and the demonstrated scenario are required.");
  checkFormat(local, mode);
  return {
    mode,
    path: local,
    scenario,
    head,
    hash: createHash("sha256").update(bytes).digest("hex"),
  };
}

export function verifyEvidence(asset, head) {
  if (evidence(asset, head).hash !== asset.hash) {
    throw new Error("Evidence changed after validation.");
  }
}

export const attachmentPath = (asset) =>
  `./.deliver-pr/${basename(asset.path)}`;
const marker = (asset) =>
  `<!-- deliver-pr evidence ${asset.head} ${asset.hash} -->`;
const end = "<!-- /deliver-pr evidence -->";

export function evidenceBlock(asset) {
  const content =
    asset.mode === "visual"
      ? `![${asset.scenario.replaceAll("]", "")}](${attachmentPath(asset)})`
      : `    ${readFileSync(asset.path, "utf8").trim().slice(0, 4000).replaceAll("\n", "\n    ")}`;
  return `${marker(asset)}\n\n${content}\n\n${end}`;
}

export function publishedEvidence(body, asset) {
  const section = body.split(marker(asset))[1]?.split(end)[0] ?? "";
  return asset.mode === "visual"
    ? section.match(
        /https:\/\/github\.com\/user-attachments\/assets\/[a-f0-9-]+/i,
      )?.[0]
    : section.trim() && "command output in the PR";
}
