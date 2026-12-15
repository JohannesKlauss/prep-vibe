import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  noteTitleFromPath,
  revision,
  workspaceHandle,
  type Campaign,
  type CampaignWorkspace,
  type OpenOutcome,
  type RenameReceipt,
  type RenameRequest,
  type Revision,
  type Snapshot,
} from "../src/workspace/campaign-workspace";
import type { PdfFilename } from "../src/workspace/campaign-pdf-store";
import { deletionId, type DeletionId } from "../src/campaign/deletion/note-deletion-contract";
import { applySourceEditStep } from "../src/drafts/source-edits";
import { notePropertiesFromSnapshot } from "../src/campaign/notes/note-properties";
import { pfmMarker } from "../src/authoring/pfm/note-protection";
import stationCommand from "./fixtures/glass-station/Factions/Station Command.md?raw";
import catalog from "./fixtures/glass-station/Notes/Block catalog.md?raw";
import fallbacks from "./fixtures/glass-station/Notes/Block source fallbacks.md?raw";
import custodian from "./fixtures/glass-station/NPCs/Relay Custodian.md?raw";
import dispatchNotes from "./fixtures/glass-station/Notes/Dispatch Notes.md?raw";
import gallery from "./fixtures/glass-station/Rooms/The Relay Gallery.md?raw";
import location from "./fixtures/glass-station/Rooms/Glass Station and the outlying relay platforms.md?raw";
import session from "./fixtures/glass-station/Sessions/Signal at Glass Station.md?raw";
import pfmScene from "./fixtures/glass-station/Sessions/Signal Under Glass.md?raw";

const notes = new Map([
  ["Factions/Station Command.md", stationCommand],
  ["NPCs/Relay Custodian.md", `${pfmMarker}\n\n${custodian}`],
  ["Notes/Dispatch Notes.md", dispatchNotes],
  ["Notes/Block catalog.md", catalog],
  ["Notes/Block source fallbacks.md", fallbacks],
  ["Rooms/The Relay Gallery.md", `${pfmMarker}\n\n${gallery}`],
  ["Rooms/Glass Station and the outlying relay platforms.md", location],
  ["Sessions/Signal at Glass Station.md", `${pfmMarker}\n\n${session}`],
  ["Sessions/Signal Under Glass.md", pfmScene],
]);

function campaignFrom(documents: ReadonlyMap<string, string>): Campaign {
  const context = {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    createDirectories: defaultCreateDirectories,
    notes: [],
    pdfs: [],
  };

  return {
    ...context,
    notes: Array.from(documents, ([filename, markdownLf]) => {
      const path = v.parse(notePath, filename);

      return {
        path,
        title: noteTitleFromPath(path),
        properties: notePropertiesFromSnapshot({ markdownLf }),
      };
    }),
  };
}

const campaign = campaignFrom(notes);

export function glassStationWorkspaceFromNotes(documents: ReadonlyMap<string, string>) {
  return glassStationWorkspace(Result.succeed(Option.some(campaignFrom(documents))), documents);
}

export function glassStationWorkspaceWithNote(path: string, update: (source: string) => string) {
  const sources = new Map(notes);
  const source = sources.get(path);

  if (source === undefined) throw new Error(`Unknown Glass Station note: ${path}`);

  sources.set(path, update(source));

  return glassStationWorkspace(undefined, sources);
}

export function roomParentsWorkspace(): CampaignWorkspace {
  const sources = new Map(notes);
  sources.set(
    "Rooms/The Relay Gallery.md",
    `---\ntype: room\n---\n${pfmMarker}\n\n[relay]: https://example.com\n\n${gallery}`,
  );

  return glassStationWorkspace(Result.succeed(Option.some(campaignFrom(sources))), sources);
}

const sourceNavigationAnchor = "6A92BCA9-6395-46E7-9E1D-33212C6EBC23";
const referenceNavigationAnchor = "6a92bca9-6395-46e7-9e1d-33212c6ebc24";
const taskNavigationAnchor = "6a92bca9-6395-46e7-9e1d-33212c6ebc25";

export function sourceNavigationWorkspace(): CampaignWorkspace {
  const sources = new Map(notes);
  const heading = "## Features";
  const clue = "The access log shows a door opening one minute into the future.";
  const destination = "../Rooms/The%20Relay%20Gallery.md";
  const marker = `<!-- prep-vibe:block ${sourceNavigationAnchor} -->`;

  const source = gallery
    .replace(heading, `${marker}\n${heading}`)
    .replace(clue, ["> - ```text", ">", ">   " + clue, ">   ```"].join("\n"));

  sources.set(
    "Rooms/The Relay Gallery.md",
    [
      pfmMarker,
      source,
      `<!-- prep-vibe:block ${referenceNavigationAnchor} -->\n[Station Command][]`,
      "[Station Command]: <../Factions/Station%20Command.md>",
      `<!-- prep-vibe:block ${taskNavigationAnchor} -->\n## Wants and requests\n\n- [ ] `,
    ].join("\n\n"),
  );
  sources.set(
    "Sessions/Signal at Glass Station.md",
    [
      pfmMarker,
      session,
      `<NoteEmbed destination="${destination}" anchor="${sourceNavigationAnchor}" />`,
      `[Read the access log](${destination}#${sourceNavigationAnchor})`,
      `[Read the relay reference](${destination}#${referenceNavigationAnchor})`,
      `[Open the relay task](${destination}#${taskNavigationAnchor})`,
    ].join("\n\n"),
  );

  return glassStationWorkspace(Result.succeed(Option.some(campaignFrom(sources))), sources);
}

export function glassStationWorkspace(
  restore: OpenOutcome = Result.succeed(Option.some(campaign)),
  sources: ReadonlyMap<string, string> = notes,
): CampaignWorkspace {
  const documents = new Map(sources);
  const revisions = new Map<string, number>();
  const trash = new Map<DeletionId, { path: string; markdownLf: string }>();
  const renames = new Map<string, RenameReceipt>();
  const pdfs = new Map<PdfFilename, ArrayBuffer>();
  const pdfEntries = () => [...pdfs.keys()].map((name) => ({ name }));
  const pdfMissing = { kind: "pdf-unavailable", message: "That PDF is unavailable." } as const;

  const pdfTaken = (name: PdfFilename) =>
    ({ kind: "name-taken", name, message: "That PDF already exists." }) as const;

  function revisionFor(version: number): Revision {
    return v.parse(revision, version.toString(16).padStart(64, "0"));
  }

  const noteRevision = (path: string) => revisionFor(revisions.get(path) ?? 0);

  function updateSource(snapshot: Snapshot, version: number) {
    documents.set(snapshot.path, snapshot.markdownLf);
    revisions.set(snapshot.path, version);
  }

  const listSources = () =>
    Result.succeed(Array.from(documents.keys(), (path) => v.parse(notePath, path)));

  async function stageRewrites(
    { workspace, move, rewrites }: RenameRequest,
    read: CampaignWorkspace["readNote"],
  ) {
    const staged = [];

    for (const { source, base, edit } of rewrites) {
      const saved = await read(workspace, source);

      if (Result.isFailure(saved) || saved.value.revision !== base) return;

      const next = applySourceEditStep(saved.value, edit);

      if (!next) return;

      const path = source === move.from ? move.to : source;
      const version = (revisions.get(source) ?? 0) + 1;
      const snapshot = { ...next, path, revision: revisionFor(version) };
      staged.push({ source, snapshot, version });
    }

    return staged;
  }

  return {
    async listPdfs() {
      return Result.succeed(pdfEntries());
    },
    async importPdf({ workspace, name, bytes }) {
      if (pdfs.has(name)) return Result.fail(pdfTaken(name));

      pdfs.set(name, bytes.slice(0));

      return Result.succeed({ kind: "imported", workspace, name });
    },
    async readPdf({ name }) {
      const bytes = pdfs.get(name);

      return bytes ? Result.succeed(bytes.slice(0)) : Result.fail(pdfMissing);
    },
    async renamePdf({ workspace, move }) {
      const bytes = pdfs.get(move.from);

      if (!bytes) return Result.fail(pdfMissing);

      if (move.from !== move.to && pdfs.has(move.to)) return Result.fail(pdfTaken(move.to));

      pdfs.delete(move.from);
      pdfs.set(move.to, bytes);

      return Result.succeed({ kind: "renamed", workspace, move });
    },
    async deletePdf({ workspace, name }) {
      return pdfs.delete(name)
        ? Result.succeed({ kind: "deleted", workspace, name })
        : Result.fail(pdfMissing);
    },
    async importNoteImage() {
      return Result.fail({ kind: "write-failed", message: "Image storage is unavailable." });
    },
    async readNoteImage() {
      return Result.fail({ kind: "read-failed", message: "Image storage is unavailable." });
    },
    async deletionCatalog() {
      return listSources();
    },
    async listReferenceSources() {
      return listSources();
    },
    async renameNote(request) {
      const { workspace, operationId, move, base } = request;
      const previous = renames.get(operationId);

      if (previous) return Result.succeed(previous);

      const rejected = () =>
        Result.fail({
          kind: "rejected" as const,
          cause: { kind: "write-failed" as const, message: "The source or destination changed." },
        });

      const original = await this.readNote(workspace, move.from);

      if (Result.isFailure(original) || original.value.revision !== base) return rejected();

      if (documents.has(move.to)) return rejected();

      const staged = await stageRewrites(request, (handle, path) => this.readNote(handle, path));

      if (!staged) return rejected();

      updateSource({ ...original.value, path: move.to }, revisions.get(move.from) ?? 0);
      documents.delete(move.from);
      revisions.delete(move.from);

      for (const { snapshot, version } of staged) updateSource(snapshot, version);

      const receipt = {
        operationId,
        move,
        revision: noteRevision(move.to),
        rewritten: staged.map(({ source, snapshot }) => ({ source, snapshot })),
      };

      renames.set(operationId, receipt);

      return Result.succeed(receipt);
    },
    async deleteNote({ target, observed, rewrites }) {
      if (rewrites.length)
        return Result.fail({ kind: "invalid-request", message: "Unexpected note rewrite." });

      const unchanged = observed.every(
        ({ path, revision }) => documents.has(path) && noteRevision(path) === revision,
      );

      if (observed.length !== documents.size || !unchanged) {
        return Result.fail({
          kind: "stale-preview",
          paths: [target],
          message: "The notes changed.",
        });
      }

      const markdownLf = documents.get(target);

      if (markdownLf === undefined) {
        return Result.fail({ kind: "note-unavailable", message: "The note is unavailable." });
      }

      const id = v.parse(deletionId, crypto.randomUUID());
      trash.set(id, { path: target, markdownLf });
      documents.delete(target);

      return Result.succeed({
        deletionId: id,
        target,
        rewrites: [],
      });
    },
    async restoreNote({ workspace, deletionId, rewrites }) {
      if (workspace !== campaign.workspace || rewrites.length) {
        return Result.fail({ kind: "invalid-request", message: "Invalid restore request." });
      }

      const item = trash.get(deletionId);

      if (!item) {
        return Result.fail({ kind: "invalid-request", message: "The deletion is unavailable." });
      }

      const path = v.parse(notePath, item.path);

      if (documents.has(path)) {
        return Result.fail({
          kind: "restore-blocked",
          paths: [path],
          message: "A file already exists at the original path.",
        });
      }

      documents.set(path, item.markdownLf);
      trash.delete(deletionId);

      const restored = await this.readNote(workspace, path);

      return Result.isSuccess(restored)
        ? Result.succeed({ target: restored.value, sources: [] })
        : restored;
    },
    async createNote({ workspace, target, initialMarkdownLf }) {
      if (documents.has(target)) {
        return Result.fail({ kind: "path-taken", path: target });
      }

      documents.set(target, initialMarkdownLf);

      return this.readNote(workspace, target);
    },
    async saveDraft(draft) {
      const before = documents.get(draft.path);

      if (before === undefined || draft.workspace !== campaign.workspace) {
        return Result.fail({ kind: "note-unavailable", message: "That note is unavailable." });
      }

      if (draft.base !== noteRevision(draft.path)) {
        return Result.fail({ kind: "write-failed", message: "That note changed." });
      }

      let markdown = before;

      for (const step of draft.steps) {
        let next = "";
        let offset = 0;

        for (const change of step.changes) {
          next += markdown.slice(offset, change.fromUtf16) + change.insertLf;
          offset = change.toUtf16;
        }

        markdown = next + markdown.slice(offset);
      }

      documents.set(draft.path, markdown);
      revisions.set(draft.path, (revisions.get(draft.path) ?? 0) + 1);

      return Result.succeed({ revision: noteRevision(draft.path) });
    },
    async recoverDraft() {
      return Result.succeed(undefined);
    },
    async createAndLink({ draft, plan }) {
      if (documents.has(plan.target)) {
        return Result.fail({ kind: "path-taken", path: plan.target });
      }

      const saved = await this.saveDraft({
        ...draft,
        steps: [...draft.steps, { changes: [plan.linkEdit] }],
      });

      if (Result.isFailure(saved)) {
        return saved;
      }

      documents.set(plan.target, plan.initialMarkdownLf);

      return Result.succeed({ path: plan.target, revision: saved.value.revision });
    },
    async openLast() {
      return Result.isSuccess(restore) && Option.isSome(restore.value) && pdfs.size
        ? Result.succeed(Option.some({ ...restore.value.value, pdfs: pdfEntries() }))
        : restore;
    },
    async chooseAndOpen() {
      return Result.isSuccess(restore) && Option.isSome(restore.value)
        ? Result.succeed(Option.none())
        : Result.succeed(Option.some({ ...campaign, pdfs: pdfEntries() }));
    },
    async openDraft(workspace, path) {
      const result = await this.readNote(workspace, path);

      return Result.isSuccess(result)
        ? Result.succeed({ kind: "ready", snapshot: result.value })
        : result;
    },
    async readNote(workspace, path) {
      const markdownLf = documents.get(path);

      if (workspace !== campaign.workspace || markdownLf === undefined) {
        return Result.fail({ kind: "note-unavailable", message: "That note is unavailable." });
      }

      return Result.succeed({
        path,
        revision: noteRevision(path),
        markdownLf,
        lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf"),
      });
    },
  };
}

export const glassStationNotes = campaign.notes;
