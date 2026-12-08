import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gh, list } from "./github.mjs";
import { repo, state } from "./worktree.mjs";

export const lens = "coldtea-pr-lens[bot]";
export function lensReview(comment, head) {
  const marker = comment?.body.match(/<!-- pr-lens:state (\{[^\n]*\}) -->/);
  if (!marker) return false;
  const metadata = JSON.parse(marker[1]);
  const review = (comment.body.split("**Review**")[1] ?? "").replaceAll(
    /<[^>]+>/g,
    "",
  );
  return (
    metadata.headSha === head &&
    !metadata.outdated &&
    new RegExp(`reviewed[^a-f0-9\n]*${head.slice(0, 7)}[a-f0-9]*\\b`, "i").test(
      review,
    )
  );
}

export function requestLens(pr, head, openedAt) {
  const marker = resolve(state, `lens-request-${head}`);
  if (Date.now() - openedAt < 5 * 60_000 || existsSync(marker)) return;
  const previous = list(`issues/${pr}/comments?per_page=100`).some(
    (comment) =>
      comment.body === "@pr-lens draw" &&
      Date.parse(comment.created_at) >= openedAt,
  );
  if (!previous)
    gh("pr", "comment", String(pr), "-R", repo, "--body", "@pr-lens draw");
  writeFileSync(marker, "requested\n");
}
