import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type {
  Campaign,
  CampaignWorkspace,
  NotePath,
  TypedNoteEntry,
  WorkspaceError,
  WorkspaceHandle,
} from "../../workspace/campaign-workspace";
import {
  sameSearchVersion,
  type SearchPassage,
  type SearchQuery,
  type SearchSource,
  type SearchSourceVersion,
} from "./note-search";
import { projectSearchPassages } from "./search-note-passages";
import { createPassageIndex, rankTextMatches } from "./search-text-ranking";

export type SearchSourceHost = {
  readOpenDraft(path: NotePath): Option.Option<SearchSource>;
  readNote: CampaignWorkspace["readNote"];
};

export type TextSearchOutcome = {
  results: ReturnType<typeof rankTextMatches>;
  unreadable: readonly NotePath[];
};

export async function readSearchSource(
  host: SearchSourceHost,
  handle: WorkspaceHandle,
  note: TypedNoteEntry,
): Result.ResultAsync<SearchSource, WorkspaceError> {
  const draft = host.readOpenDraft(note.path);

  if (Option.isSome(draft)) return Result.succeed(draft.value);

  try {
    return await Result.pipe(
      host.readNote(handle, note.path),
      Result.map((snapshot): SearchSource => ({
        note,
        markdownLf: snapshot.markdownLf,
        version: { kind: "saved", revision: snapshot.revision },
      })),
    );
  } catch {
    return Result.fail({ kind: "note-unavailable", message: "This note couldn’t be read." });
  }
}

type Projection = {
  version: SearchSourceVersion;
  title: string;
  passages: readonly SearchPassage[];
};

type Corpus = {
  campaign: Campaign;
  index: ReturnType<typeof createPassageIndex>;
  unreadable: readonly NotePath[];
};

function indexCatalog(campaign: Campaign, loaded: readonly (Projection | undefined)[]): Corpus {
  const passages: SearchPassage[] = [];
  const unreadable: NotePath[] = [];

  for (const [index, note] of campaign.notes.entries()) {
    const projection = loaded[index];

    if (projection) {
      for (const passage of projection.passages) passages.push(passage);
    } else {
      unreadable.push(note.path);
    }
  }

  return { campaign, index: createPassageIndex(passages), unreadable };
}

const readLimit = 4;
const emptyOutcome: TextSearchOutcome = { results: [], unreadable: [] };

// Keep pending IPC reads in the same pool even when the query that started them is gone.
export function campaignTextSearch(host: SearchSourceHost) {
  const inFlight = new Set<Result.ResultAsync<SearchSource, WorkspaceError>>();
  const projections = new Map<NotePath, Projection>();
  const validated = new Set<NotePath>();
  let workspace: WorkspaceHandle | undefined;
  let corpus: Corpus | undefined;
  let generation = 0;

  function refresh(handle: WorkspaceHandle) {
    if (workspace !== handle) {
      projections.clear();
      workspace = handle;
    }

    validated.clear();
    generation += 1;
    corpus = undefined;
  }

  function invalidate(path: NotePath) {
    validated.delete(path);
    generation += 1;
    corpus = undefined;
  }

  function project(source: SearchSource, campaign: Campaign) {
    const { path, title } = source.note;
    const previous = projections.get(path);

    if (previous?.title === title && sameSearchVersion(previous.version, source.version)) {
      return previous;
    }

    const passages = projectSearchPassages(source, { campaign, path, title });
    const next = { version: source.version, title, passages };

    projections.set(path, next);

    return next;
  }

  async function readAvailable(campaign: Campaign, note: TypedNoteEntry, current: () => boolean) {
    while (inFlight.size >= readLimit) {
      await Promise.race(inFlight);

      if (!current()) return;
    }

    const pending = readSearchSource(host, campaign.workspace, note);
    inFlight.add(pending);

    try {
      const result = await pending;

      if (current() && Result.isSuccess(result)) return result.value;
    } finally {
      inFlight.delete(pending);
    }
  }

  function savedProjection(note: TypedNoteEntry) {
    const previous = projections.get(note.path);

    if (previous?.version.kind !== "saved" || previous.title !== note.title) return;

    if (validated.has(note.path)) return previous;
  }

  async function collect(campaign: Campaign, note: TypedNoteEntry, current: () => boolean) {
    const draft = host.readOpenDraft(note.path);

    if (Option.isSome(draft)) return project(draft.value, campaign);

    const previous = savedProjection(note);

    if (previous) return previous;

    const source = await readAvailable(campaign, note, current);

    if (!source || !current()) return;

    if (source.version.kind === "saved") validated.add(note.path);

    return project(source, campaign);
  }

  async function build(campaign: Campaign, current: () => boolean) {
    const loaded: (Projection | undefined)[] = [];
    let next = 0;

    async function worker() {
      while (current() && next < campaign.notes.length) {
        const index = next++;
        loaded[index] = await collect(campaign, campaign.notes[index], current);
      }
    }

    await Promise.all(Array.from({ length: Math.min(readLimit, campaign.notes.length) }, worker));

    if (!current()) return;

    return indexCatalog(campaign, loaded);
  }

  function hasCorpus(campaign: Campaign) {
    return corpus?.campaign === campaign;
  }

  function cached(campaign: Campaign, query: SearchQuery): TextSearchOutcome | undefined {
    if (!query.words.length) return emptyOutcome;

    if (corpus?.campaign === campaign) {
      return {
        results: rankTextMatches(query, corpus.index, campaign.notes),
        unreadable: corpus.unreadable,
      };
    }
  }

  async function search(campaign: Campaign, query: SearchQuery, signal: AbortSignal) {
    if (signal.aborted) return emptyOutcome;

    const previous = cached(campaign, query);

    if (previous) return previous;

    if (workspace !== campaign.workspace) refresh(campaign.workspace);

    const request = generation;
    const current = () => !signal.aborted && generation === request;
    const built = await build(campaign, current);

    if (!built || !current()) return emptyOutcome;

    corpus = built;

    return cached(campaign, query) ?? emptyOutcome;
  }

  return { refresh, invalidate, cached, hasCorpus, search };
}

export type CampaignTextSearch = ReturnType<typeof campaignTextSearch>;
