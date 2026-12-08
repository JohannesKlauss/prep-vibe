import { pages } from "./github.mjs";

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

export function checkResults(head) {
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
