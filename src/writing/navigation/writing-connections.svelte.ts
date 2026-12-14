import { Result } from "@praha/byethrow";
import { untrack } from "svelte";
import { projectPfm, projectPfmInContext, type PfmDocument } from "../../authoring/pfm/pfm";
import type { Campaign, CampaignWorkspace, NotePath } from "../../workspace/campaign-workspace";
import { connectionsForNote, linkedNotePaths } from "./note-connections";

type LinkTargets = Map<NotePath, ReadonlySet<NotePath>>;

type SavedLinks = { campaign: Campaign; targets: LinkTargets };

type ConnectionsHost<Session> = {
  campaign(): Campaign | undefined;
  activePath(): NotePath | undefined;
  mounted(): ReadonlyMap<NotePath, Session>;
  readDraft(session: Session): PfmDocument | undefined;
  sourceGeneration(): number;
  readNote: CampaignWorkspace["readNote"];
};

async function readSavedTargets(
  readNote: CampaignWorkspace["readNote"],
  campaign: Campaign,
  path: NotePath,
) {
  try {
    const opened = await readNote(campaign.workspace, path);

    if (Result.isSuccess(opened)) {
      return linkedNotePaths(projectPfm(opened.value.markdownLf, { campaign, path }));
    }
  } catch {
    return;
  }
}

async function loadSavedTargets(
  readNote: CampaignWorkspace["readNote"],
  current: SavedLinks,
  mounted: ReadonlyMap<NotePath, unknown>,
  signal: AbortSignal,
) {
  const { campaign, targets } = current;

  for (const { path } of campaign.notes) {
    if (mounted.has(path) || targets.has(path)) continue;

    const links = await readSavedTargets(readNote, campaign, path);

    if (signal.aborted) return;

    if (links) targets.set(path, links);
  }
}

function savedConnections<Session>(host: ConnectionsHost<Session>, isOpen: () => boolean) {
  let saved = $state.raw<SavedLinks>();
  let cache: SavedLinks | undefined;
  const hasNote = $derived(host.activePath() !== undefined);

  $effect(() => {
    const campaign = host.campaign();
    const mounted = host.mounted();

    if (!campaign) {
      cache = undefined;
      saved = undefined;

      return;
    }

    if (cache?.campaign !== campaign) cache = { campaign, targets: new Map() };

    const current = cache;

    for (const path of mounted.keys()) current.targets.delete(path);
    saved = { campaign, targets: new Map(current.targets) };

    if (!hasNote || !isOpen()) return;

    const controller = new AbortController();
    untrack(() => {
      void loadSavedTargets(host.readNote, current, mounted, controller.signal).then(() => {
        if (!controller.signal.aborted) saved = { campaign, targets: new Map(current.targets) };
      });
    });

    return () => controller.abort();
  });

  return () => saved;
}

function draftConnections<Session>(host: ConnectionsHost<Session>, campaign: Campaign) {
  host.sourceGeneration();

  const targets: LinkTargets = new Map();

  for (const [path, session] of host.mounted()) {
    const document = host.readDraft(session);

    if (!document) continue;

    const context = { ...document.context, campaign, path };
    targets.set(path, linkedNotePaths(projectPfmInContext(document, context)));
  }

  return targets;
}

export function writingConnections<Session>(host: ConnectionsHost<Session>) {
  let open = $state(true);
  const readSaved = savedConnections(host, () => open);
  const campaign = $derived(host.campaign());
  const drafts = $derived(campaign ? draftConnections(host, campaign) : []);

  const current = $derived.by(() => {
    const path = host.activePath();

    if (!campaign || !path) return;

    const saved = readSaved();
    const targets = new Map(saved?.campaign === campaign ? saved.targets : []);

    for (const [source, links] of drafts) targets.set(source, links);

    return connectionsForNote(campaign.notes, targets, path);
  });

  return {
    get open() {
      return open;
    },
    toggle() {
      open = !open;
    },
    get current() {
      return current;
    },
  };
}
