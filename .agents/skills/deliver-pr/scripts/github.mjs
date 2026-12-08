import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, extname, resolve, sep } from "node:path";
import {
  api,
  checkedCandidate,
  cleanCandidate,
  command,
  git,
  repo,
  state,
} from "./worktree.mjs";

const lens = "coldtea-pr-lens[bot]";
const rabbit = "coderabbitai[bot]";
const bots = new Set([lens, rabbit]);

const gh = (...args) => command("gh", args);
const get = (path) => api(`repos/${repo}/${path}`);
const list = (path) =>
  api("--paginate", "--slurp", `repos/${repo}/${path}`).flat();
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function evidence({ mode, path, scenario }, head) {
  cleanCandidate(head);
  const local = realpathSync(resolve(path));
  if (!local.startsWith(realpathSync(state) + sep)) {
    throw new Error(
      "Copy the evidence into .deliver-pr/ before submitting it.",
    );
  }
  const bytes = readFileSync(local);
  if (!bytes.length || !scenario.trim())
    throw new Error("Evidence and the demonstrated scenario are required.");
  const extension = extname(local).toLowerCase();
  if (mode === "visual") {
    if ([".png", ".jpg", ".jpeg"].includes(extension)) {
      const dimensions = command("sips", [
        "-g",
        "pixelWidth",
        "-g",
        "pixelHeight",
        local,
      ]);
      if (
        !/pixelWidth: [1-9]\d*/.test(dimensions) ||
        !/pixelHeight: [1-9]\d*/.test(dimensions)
      ) {
        throw new Error("The screenshot could not be decoded.");
      }
    } else if ([".mp4", ".mov"].includes(extension)) {
      const probe = command("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name",
        "-of",
        "csv=p=0",
        local,
      ]);
      if (!probe) throw new Error("The clip has no video stream.");
    } else {
      throw new Error("Use a PNG, JPEG, MP4, or MOV file.");
    }
  } else if (extension !== ".txt") {
    throw new Error("Use a .txt file containing reproducible command output.");
  }
  return {
    mode,
    path: local,
    scenario,
    head,
    hash: createHash("sha256").update(bytes).digest("hex"),
  };
}

export function evidenceBlock(asset, link = "") {
  const marker = `<!-- deliver-pr evidence ${asset.head} ${asset.hash} -->`;
  const content =
    asset.mode === "visual"
      ? link ||
        `![${asset.scenario.replaceAll("]", "")}](./.deliver-pr/${basename(asset.path)})`
      : `    ${readFileSync(asset.path, "utf8").trim().slice(0, 4000).replaceAll("\n", "\n    ")}`;
  return `${marker}\n\n${content}\n\n<!-- /deliver-pr evidence -->`;
}

function publishedEvidence(body, asset) {
  const marker = `<!-- deliver-pr evidence ${asset.head} ${asset.hash} -->`;
  const section =
    body.split(marker)[1]?.split("<!-- /deliver-pr evidence -->")[0] ?? "";
  return asset.mode === "visual"
    ? section.match(
        /https:\/\/github\.com\/user-attachments\/assets\/[a-f0-9-]+/i,
      )?.[0]
    : section.trim() && "command output in the PR";
}

export function publish({ issue, head, base, title, summary, risk, asset }) {
  const { branch } = checkedCandidate(head, base);
  const verified = evidence(asset, head);
  // Use the same relative path in the body and in the attachment arguments.
  const attachment = `./.deliver-pr/${basename(asset.path)}`;
  if (resolve(attachment) !== asset.path)
    throw new Error("Store evidence directly under .deliver-pr/.");
  if (verified.hash !== asset.hash)
    throw new Error("Evidence changed after validation.");
  const branchQuery = encodeURIComponent(`JohannesKlauss:${branch}`);
  const existing = list(
    `pulls?state=open&base=main&head=${branchQuery}&per_page=100`,
  )[0];
  if (
    existing &&
    !new RegExp(`\\b(?:closes|fixes|resolves) #${issue}\\b`, "i").test(
      existing.body ?? "",
    )
  ) {
    throw new Error("The existing PR is not linked to this issue.");
  }
  if (
    git("ls-remote", "--heads", "origin", `refs/heads/${branch}`).split(
      "\t",
    )[0] !== head
  ) {
    gitWithHooks(branch, head);
  }
  let pr = existing && get(`pulls/${existing.number}`);
  if (pr && pr.head.sha !== head)
    throw new Error("GitHub has not observed the pushed commit yet.");
  if (!pr || !publishedEvidence(pr.body ?? "", asset)) {
    const body = resolve(state, `pr-${head}.md`);
    writeFileSync(
      body,
      `## Summary\n\n${summary}\n\nCloses #${issue}\n\n## Evidence\n\n${asset.scenario}\n\n${evidenceBlock(asset)}\n\n## Merge Danger\n\n${risk}\n`,
    );
    const args = pr
      ? ["pr", "edit", String(pr.number)]
      : ["pr", "create", "--draft", "--base", "main", "--head", branch];
    args.push("-R", repo, "--title", title, "--body-file", body);
    if (asset.mode === "visual") args.push("--attach", attachment);
    gh(...args);
    pr = get(
      `pulls/${existing?.number ?? list(`pulls?state=open&base=main&head=${branchQuery}&per_page=100`)[0].number}`,
    );
  }
  const link = publishedEvidence(pr.body ?? "", asset);
  if (!link || pr.head.sha !== head)
    throw new Error("The PR is missing its evidence or has a different head.");
  if (pr.draft) gh("pr", "ready", String(pr.number), "-R", repo);
  return { number: pr.number, url: pr.html_url, link, started: Date.now() };
}

function gitWithHooks(branch, head) {
  command("git", ["push", "origin", `${head}:refs/heads/${branch}`], {
    timeout: 45 * 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function latestChecks(head) {
  return api(
    "--paginate",
    "--slurp",
    `repos/${repo}/commits/${head}/check-runs?per_page=100`,
  )
    .flatMap((page) => page.check_runs)
    .sort((a, b) => b.id - a.id);
}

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

export function inspect(prNumber, head, asset) {
  const pr = get(`pulls/${prNumber}`);
  if (pr.head.sha !== head)
    throw new Error("The PR head changed outside the workflow.");
  if (pr.state !== "open" || pr.draft)
    throw new Error("The PR must be open and ready for bot review.");
  const link = publishedEvidence(pr.body ?? "", asset);
  if (!link) throw new Error("The PR evidence is missing.");
  const checks = latestChecks(head);
  const expected = [
    ["Frontend (Linux)", "github-actions"],
    ["CodeScene Code Health Review (main)", "codescene-access"],
    ["PR Lens", "coldtea-pr-lens"],
    ["CodeRabbit", "coderabbitai"],
  ];
  const byName = expected.map(([name, app]) => {
    const check = checks.find(
      (run) => run.name === name && run.app.slug === app,
    );
    const conclusion =
      name === "CodeRabbit" &&
      check?.conclusion === "success" &&
      !check.output?.summary?.includes("Review completed")
        ? "unconfirmed"
        : check?.conclusion;
    return {
      name,
      status: check?.status ?? "missing",
      conclusion,
      url: check?.details_url,
    };
  });
  const issueComments = list(`issues/${prNumber}/comments?per_page=100`);
  const sticky = issueComments
    .filter((comment) => comment.user.login === lens)
    .at(-1);
  const reviews = list(`pulls/${prNumber}/reviews?per_page=100`).filter(
    (review) => bots.has(review.user.login),
  );
  const reviewComments = list(`pulls/${prNumber}/comments?per_page=100`).filter(
    (comment) => bots.has(comment.user.login) && !comment.in_reply_to_id,
  );
  const reports = [
    ...reviewComments.map((comment) => ({
      id: `thread-${comment.id}`,
      body: comment.body,
      path: comment.path,
      url: comment.html_url,
    })),
    ...reviews
      .filter((review) => review.body?.trim())
      .map((review) => ({
        id: `review-${review.id}`,
        body: review.body,
        url: review.html_url,
      })),
    ...(sticky && lensReview(sticky, head)
      ? [
          {
            id: `lens-${sticky.id}`,
            body: sticky.body.split("**Review**")[1],
            url: sticky.html_url,
          },
        ]
      : []),
  ];
  const failed = byName.some(
    (check) =>
      check.status === "completed" &&
      !["success", "cancelled", "stale", "unconfirmed"].includes(
        check.conclusion,
      ),
  );
  const currentLens =
    lensReview(sticky, head) ||
    reviews.some(
      (review) => review.user.login === lens && review.commit_id === head,
    );
  return {
    failed,
    ready:
      byName.every((check) => check.conclusion === "success") && currentLens,
    checks: byName,
    currentLens,
    reports,
    signature: digest(reports),
    link,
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

export function merge(pr, head, base, asset, signature) {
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
