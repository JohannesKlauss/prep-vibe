import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";

const minimumAgeMs = 7 * 24 * 60 * 60 * 1000;
const cutoff = Date.now() - minimumAgeMs;
const cratesIo = "registry+https://github.com/rust-lang/crates.io-index";
const lockfile = await readFile(new URL("../src-tauri/Cargo.lock", import.meta.url), "utf8");

const locked = [];

for (const section of lockfile.split(/^\[\[package\]\]\s*$/m).slice(1)) {
  const name = /^name = "([^"]+)"$/m.exec(section)?.[1];
  const version = /^version = "([^"]+)"$/m.exec(section)?.[1];
  const source = /^source = "([^"]+)"$/m.exec(section)?.[1];

  if (!name || !version) {
    throw new Error("Unrecognized package entry in Cargo.lock.");
  }

  if (source === cratesIo) {
    locked.push({ name, version });
  } else if (source || name !== "prep-vibe") {
    throw new Error(`Cannot verify the publication of ${name}@${version} from ${source}.`);
  }
}

if (locked.length === 0) {
  throw new Error("No crates.io dependencies found in Cargo.lock.");
}

function indexPath(name) {
  if (name.length <= 2) {
    return `${name.length}/${name}`;
  }

  if (name.length === 3) {
    return `3/${name[0]}/${name}`;
  }

  return `${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`;
}

async function fetchRegistry(url) {
  for (const delay of [0, 500, 1500]) {
    await setTimeout(delay);

    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "prep-vibe-cargo-age (github.com/JohannesKlauss/prep-vibe)" },
        signal: AbortSignal.timeout(15_000),
      });

      if (response.ok) {
        return response;
      }
    } catch (error) {
      if (delay === 1500) {
        throw error;
      }
    }
  }

  throw new Error(`Registry fetch failed at ${url}.`);
}

const indexRequests = new Map();

async function indexedRelease(name, version) {
  let index = indexRequests.get(name);

  if (!index) {
    index = fetchRegistry(`https://index.crates.io/${indexPath(name)}`).then((reply) =>
      reply.text(),
    );
    indexRequests.set(name, index);
  }

  const release = (await index)
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((entry) => entry.vers === version);

  if (!release) {
    throw new Error("Version missing from the crates.io index.");
  }

  return release;
}

async function publicationTime(name, version, release) {
  if (release.pubtime) return release.pubtime;
  const reply = await fetchRegistry(`https://crates.io/api/v1/crates/${name}/${version}`);
  const exact = await reply.json();

  return exact.version?.created_at;
}

function hasCooldownException(name, version, timestamp, release) {
  // Owner-approved for #51 because crates.io yanked the older compatible releases.
  const exception = name === "pin-project-lite" && version === "0.2.19";

  if (!exception || release.yanked !== false) return false;

  return timestamp === Date.parse("2026-12-02T16:29:14Z");
}

async function verify(name, version) {
  const release = await indexedRelease(name, version);
  const published = await publicationTime(name, version, release);
  const timestamp = Date.parse(published);

  if (!Number.isFinite(timestamp)) {
    throw new Error(`Release publication time could not be verified (${published}).`);
  }

  if (timestamp <= cutoff) {
    return;
  }

  if (hasCooldownException(name, version, timestamp, release)) {
    console.warn("Temporary Cargo cooldown exception for pin-project-lite@0.2.19 (#51).");
  } else {
    throw new Error(
      `Release must have a verified publication time at least seven days old (${published}).`,
    );
  }
}

const failures = [];
const pending = locked.values();

await Promise.all(
  Array.from({ length: 12 }, async () => {
    for (const { name, version } of pending) {
      try {
        await verify(name, version);
      } catch (error) {
        failures.push(`${name}@${version}: ${String(error)}`);
      }
    }
  }),
);

if (failures.length > 0) {
  console.error(failures.sort((left, right) => left.localeCompare(right)).join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Checked the seven-day cooldown policy for ${locked.length} locked crates.`);
}
