import { get, gh } from "./github.mjs";
import { inspect } from "./reviews.mjs";
import { checkedCandidate, repo } from "./worktree.mjs";

export function merge({ pr, head, base, asset, signature }) {
  const current = get(`pulls/${pr}`);
  if (current.merged && current.head.sha === head)
    return { url: current.html_url, sha: current.merge_commit_sha };
  checkedCandidate(head, base);
  const latest = inspect(pr, head, asset);
  if (!latest.ready || latest.signature !== signature) return null;
  gh(
    "pr",
    "merge",
    String(pr),
    "-R",
    repo,
    "--merge",
    "--match-head-commit",
    head,
  );
  const merged = get(`pulls/${pr}`);
  if (!merged.merged) throw new Error("GitHub has not confirmed the merge.");
  return { url: merged.html_url, sha: merged.merge_commit_sha };
}
