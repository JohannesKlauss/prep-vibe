import { api, command, repo } from "./worktree.mjs";

export const gh = (...args) => command("gh", args);
export const get = (path) => api(`repos/${repo}/${path}`);
export const pages = (path) =>
  api("--paginate", "--slurp", `repos/${repo}/${path}`);
export const list = (path) => pages(path).flat();
