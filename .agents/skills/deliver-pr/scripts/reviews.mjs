import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { publishedEvidence } from "./evidence.mjs";
import { get, list } from "./github.mjs";
import { checkResults } from "./checks.mjs";
import { lens, lensReview } from "./lens.mjs";
import { state } from "./worktree.mjs";

const rabbit = "coderabbitai[bot]";
const bots = new Set([lens, rabbit]);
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

export function saveReports(checks, head) {
  const path = resolve(state, `reviews-${head}.json`);
  writeFileSync(path, JSON.stringify(checks, null, 2));
  return path;
}
