import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { publishedEvidence } from "./evidence.mjs";
import { get, gh, list, pages } from "./github.mjs";
import { repo, state } from "./worktree.mjs";

const lens = "coldtea-pr-lens[bot]";
const rabbit = "coderabbitai[bot]";
const bots = new Set([lens, rabbit]);
const expectedChecks = [
  ["Frontend (Linux)", "github-actions"],
  ["CodeScene Code Health Review (main)", "codescene-access"],
  ["PR Lens", "coldtea-pr-lens"],
  ["CodeRabbit", "coderabbitai"],
];

function checkConclusion(name, check) {
  if (name !== "CodeRabbit" || check?.conclusion !== "success")
    return check?.conclusion;
  return check.output?.summary?.includes("Review completed")
    ? "success"
    : "unconfirmed";
}

function checkResults(head) {
  const runs = pages(`commits/${head}/check-runs?per_page=100`)
    .flatMap((page) => page.check_runs)
    .sort((a, b) => b.id - a.id);
  return expectedChecks.map(([name, app]) => {
    const run = runs.find(
      (check) => check.name === name && check.app.slug === app,
    );
    return {
      name,
      status: run?.status ?? "missing",
      conclusion: checkConclusion(name, run),
      url: run?.details_url,
    };
  });
}

function lensReview(comment, head) {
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

function collectReports(pr, head) {
  const sticky = list(`issues/${pr}/comments?per_page=100`)
    .filter((entry) => entry.user.login === lens)
    .at(-1);
  const reviews = list(`pulls/${pr}/reviews?per_page=100`).filter((entry) =>
    bots.has(entry.user.login),
  );
  const comments = list(`pulls/${pr}/comments?per_page=100`).filter(
    (entry) => bots.has(entry.user.login) && !entry.in_reply_to_id,
  );
  const reports = [
    ...comments.map((entry) => ({
      id: `thread-${entry.id}`,
      body: entry.body,
      path: entry.path,
      url: entry.html_url,
    })),
    ...reviews
      .filter((entry) => entry.body?.trim())
      .map((entry) => ({
        id: `review-${entry.id}`,
        body: entry.body,
        url: entry.html_url,
      })),
  ];
  const hasStickyReview = lensReview(sticky, head);
  if (hasStickyReview) {
    reports.push({
      id: `lens-${sticky.id}`,
      body: sticky.body.split("**Review**")[1],
      url: sticky.html_url,
    });
  }
  const currentLens =
    hasStickyReview ||
    reviews.some(
      (entry) => entry.user.login === lens && entry.commit_id === head,
    );
  return { reports, currentLens };
}

function checkPREvidence(pr, head, asset) {
  if (pr.head.sha !== head)
    throw new Error("The PR head changed outside the workflow.");
  if (pr.state !== "open" || pr.draft)
    throw new Error("The PR must be open and ready for bot review.");
  const link = publishedEvidence(pr.body ?? "", asset);
  if (!link) throw new Error("The PR evidence is missing.");
  return link;
}

export function inspect(prNumber, head, asset) {
  const link = checkPREvidence(get(`pulls/${prNumber}`), head, asset);
  const checks = checkResults(head);
  const { reports, currentLens } = collectReports(prNumber, head);
  return {
    failed: checks.some(
      (check) =>
        check.status === "completed" &&
        !["success", "cancelled", "stale", "unconfirmed"].includes(
          check.conclusion,
        ),
    ),
    ready:
      checks.every((check) => check.conclusion === "success") && currentLens,
    checks,
    currentLens,
    reports,
    link,
    signature: createHash("sha256")
      .update(JSON.stringify(reports))
      .digest("hex"),
  };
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

export function saveReports(checks, head) {
  const path = resolve(state, `reviews-${head}.json`);
  writeFileSync(path, JSON.stringify(checks, null, 2));
  return path;
}
