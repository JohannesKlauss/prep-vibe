import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  attachmentPath,
  evidence,
  evidenceBlock,
  publishedEvidence,
} from "./evidence.mjs";
import { get, gh, list } from "./github.mjs";
import { inspect } from "./reviews.mjs";
import { checkedCandidate, command, git, repo, state } from "./worktree.mjs";

function findPR(branch) {
  const head = encodeURIComponent(`JohannesKlauss:${branch}`);
  return list(`pulls?state=open&base=main&head=${head}&per_page=100`)[0];
}

function assertIssue(pr, issue) {
  if (
    pr &&
    !new RegExp(`\\b(?:closes|fixes|resolves) #${issue}\\b`, "i").test(
      pr.body ?? "",
    )
  ) {
    throw new Error("The existing PR is not linked to this issue.");
  }
}

function pushCandidate(branch, head) {
  const ref = `refs/heads/${branch}`;
  if (git("ls-remote", "--heads", "origin", ref).split("\t")[0] === head)
    return;
  command("git", ["push", "origin", `${head}:${ref}`], {
    timeout: 45 * 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function uploadPR({ pr, branch, issue, title, summary, risk, asset }) {
  const body = resolve(state, `pr-${asset.head}.md`);
  writeFileSync(
    body,
    `## Summary\n\n${summary}\n\nCloses #${issue}\n\n## Evidence\n\n${asset.scenario}\n\n${evidenceBlock(asset)}\n\n## Merge Danger\n\n${risk}\n`,
  );
  const args = pr
    ? ["pr", "edit", String(pr.number)]
    : ["pr", "create", "--draft", "--base", "main", "--head", branch];
  args.push("-R", repo, "--title", title, "--body-file", body);
  if (asset.mode === "visual") args.push("--attach", attachmentPath(asset));
  gh(...args);
}

function ensurePublished({
  existing,
  branch,
  issue,
  title,
  summary,
  risk,
  asset,
}) {
  const pr = existing && get(`pulls/${existing.number}`);
  if (pr && pr.head.sha !== asset.head)
    throw new Error("GitHub has not observed the pushed commit yet.");
  if (pr && publishedEvidence(pr.body ?? "", asset)) return pr;
  uploadPR({ pr, branch, issue, title, summary, risk, asset });
  const updated = existing ?? findPR(branch);
  return get(`pulls/${updated.number}`);
}

export function publish({ issue, head, base, title, summary, risk, asset }) {
  const { branch } = checkedCandidate(head, base);
  if (evidence(asset, head).hash !== asset.hash)
    throw new Error("Evidence changed after validation.");
  const existing = findPR(branch);
  assertIssue(existing, issue);
  pushCandidate(branch, head);
  const pr = ensurePublished({
    existing,
    branch,
    issue,
    title,
    summary,
    risk,
    asset,
  });
  const link = publishedEvidence(pr.body ?? "", asset);
  if (!link || pr.head.sha !== head)
    throw new Error("The PR is missing its evidence or has a different head.");
  if (pr.draft) gh("pr", "ready", String(pr.number), "-R", repo);
  return { number: pr.number, url: pr.html_url, link, started: Date.now() };
}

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
