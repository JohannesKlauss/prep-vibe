import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
  type Campaign,
  type CampaignWorkspace,
  type NotePath,
  type OpenOutcome,
  type RangeEdit,
} from "../src/campaign-workspace";
import {
  deletionId,
  type DeleteOperationId,
  type DeleteReceipt,
  type DeletionId,
  type NoteRewrite,
  type NoteVersion,
} from "../src/note-deletion-contract";
import { leadingTitle } from "../src/note-document";
import { notePropertiesFromSnapshot } from "../src/note-properties";
import { pfmMarker } from "../src/note-protection";
import { range, replaceRanges } from "../src/pfm-tree";
import stationCommand from "./fixtures/glass-station/Factions/Station Command.md?raw";
import catalog from "./fixtures/glass-station/Notes/Block catalog.md?raw";
import fallbacks from "./fixtures/glass-station/Notes/Block source fallbacks.md?raw";
import custodian from "./fixtures/glass-station/NPCs/Relay Custodian.md?raw";
import portability from "./fixtures/glass-station/Notes/Portability Exercise.md?raw";
import gallery from "./fixtures/glass-station/Rooms/The Relay Gallery.md?raw";
import location from "./fixtures/glass-station/Rooms/Glass Station and the outlying relay platforms.md?raw";
import session from "./fixtures/glass-station/Sessions/Signal at Glass Station.md?raw";
import pfmScene from "./fixtures/glass-station/Sessions/Signal Under Glass.md?raw";

const notes = new Map([
  ["Factions/Station Command.md", stationCommand],
  ["NPCs/Relay Custodian.md", `${pfmMarker}\n\n${custodian}`],
  ["Notes/Portability Exercise.md", portability],
  ["Notes/Block catalog.md", catalog],
  ["Notes/Block source fallbacks.md", fallbacks],
  ["Rooms/The Relay Gallery.md", `${pfmMarker}\n\n${gallery}`],
  ["Rooms/Glass Station and the outlying relay platforms.md", location],
  ["Sessions/Signal at Glass Station.md", `${pfmMarker}\n\n${session}`],
  ["Sessions/Signal Under Glass.md", pfmScene],
]);

function campaignFrom(documents: ReadonlyMap<string, string>): Campaign {
  return {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    createDirectories: defaultCreateDirectories,
    notes: Array.from(documents, ([filename, markdownLf]) => ({
      path: v.parse(notePath, filename),
      title: leadingTitle(markdownLf) ?? filename.slice(filename.lastIndexOf("/") + 1, -3),
      properties: notePropertiesFromSnapshot({ markdownLf }),
    })),
  };
}

const campaign = campaignFrom(notes);

function editSource(source: string, changes: readonly RangeEdit[]) {
  const inverse: RangeEdit[] = [];
  let shift = 0;

  const markdownLf = replaceRanges(
    source,
    changes.map(({ fromUtf16, toUtf16, insertLf }) => ({
      span: range(fromUtf16, toUtf16),
      replace(original) {
        const start = fromUtf16 + shift;
        inverse.push({
          ...range(start, start + insertLf.length),
          insertLf: original,
          lineEndings: Array.from(original.matchAll(/\n/g), () => "lf"),
        });
        shift += insertLf.length - original.length;

        return insertLf;
      },
    })),
  );

  return markdownLf === undefined ? undefined : { markdownLf, inverse };
}

export function roomParentsWorkspace(): CampaignWorkspace {
  const sources = new Map(notes);
  sources.set(
    "Rooms/The Relay Gallery.md",
    `---\ntype: room\n---\n${pfmMarker}\n\n[relay]: https://example.com\n\n${gallery}`,
  );

  return glassStationWorkspace(Result.succeed(Option.some(campaignFrom(sources))), sources);
}

export function glassStationWorkspace(
  restore: OpenOutcome = Result.succeed(Option.some(campaign)),
  sources: ReadonlyMap<string, string> = notes,
): CampaignWorkspace {
  const documents = new Map(sources);
  const revisions = new Map<string, number>();

  const trash = new Map<
    DeletionId,
    {
      markdownLf: string;
      receipt: DeleteReceipt;
      deletion: DeleteOperationId;
      restoration?: DeleteOperationId;
    }
  >();

  const noteRevision = (path: string) =>
    v.parse(revision, (revisions.get(path) ?? 0).toString(16).padStart(64, "0"));

  const snapshot = (path: NotePath, markdownLf: string) => ({
    path,
    revision: noteRevision(path),
    markdownLf,
    lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf" as const),
  });

  function write(path: string, markdownLf: string) {
    documents.set(path, markdownLf);
    revisions.set(path, (revisions.get(path) ?? 0) + 1);
  }

  function rewriteSources(rewrites: readonly NoteRewrite[]) {
    const staged = [];

    for (const { base, changes } of rewrites) {
      const source = documents.get(base.path);
      const edited = source !== undefined && editSource(source, changes);

      if (!edited || noteRevision(base.path) !== base.revision) return;
      staged.push({ ...edited, path: base.path });
    }

    return staged.map(({ path, markdownLf, inverse }) => {
      write(path, markdownLf);

      return { snapshot: snapshot(path, markdownLf), inverse };
    });
  }

  function stale(paths: readonly NotePath[]) {
    return Result.fail({ kind: "stale-preview" as const, paths, message: "The notes changed." });
  }

  function matchesCatalog(observed: readonly NoteVersion[]) {
    return (
      observed.length === documents.size &&
      observed.every(({ path, revision }) => documents.has(path) && noteRevision(path) === revision)
    );
  }

  function restoredReceipt(receipt: DeleteReceipt) {
    const paths = [receipt.target, ...receipt.rewrites.map(({ snapshot }) => snapshot.path)];
    const missing = paths.filter((path) => !documents.has(path));

    if (missing.length) {
      return Result.fail({
        kind: "recovery-incomplete" as const,
        paths: missing,
        message: "A restored note is unavailable.",
      });
    }

    const [target, ...sources] = paths.map((path) => snapshot(path, documents.get(path)!));

    return Result.succeed({ target, sources });
  }

  return {
    async deletionCatalog() {
      return Result.succeed(Array.from(documents.keys(), (path) => v.parse(notePath, path)));
    },
    async deleteNote({ workspace, operationId, target, observed, rewrites }) {
      if (workspace !== campaign.workspace) return stale([target]);

      const previous = [...trash.values()].find((item) => item.deletion === operationId);

      if (previous?.receipt.target === target && !previous.restoration) {
        return Result.succeed(previous.receipt);
      }

      if (!matchesCatalog(observed)) return stale([target]);
      const markdownLf = documents.get(target);

      if (markdownLf === undefined) return stale([target]);

      const rewritten = rewriteSources(rewrites);

      if (!rewritten) return stale(rewrites.map(({ base }) => base.path));

      const id = v.parse(deletionId, crypto.randomUUID());
      const receipt = { deletionId: id, target, rewrites: rewritten };
      trash.set(id, { markdownLf, receipt, deletion: operationId });
      documents.delete(target);

      return Result.succeed(receipt);
    },
    async restoreNote({ workspace, deletionId, operationId, rewrites }) {
      const invalid = { kind: "invalid-request" as const, message: "Invalid restore request." };

      if (workspace !== campaign.workspace) return Result.fail(invalid);

      const item = trash.get(deletionId);

      if (!item) return Result.fail(invalid);

      if (item.restoration) {
        return item.restoration === operationId
          ? restoredReceipt(item.receipt)
          : Result.fail(invalid);
      }

      const { target } = item.receipt;

      if (documents.has(target)) {
        return Result.fail({
          kind: "restore-blocked",
          paths: [target],
          message: "A file already exists at the original path.",
        });
      }

      const sources = rewriteSources(rewrites);

      if (!sources) {
        return Result.fail({
          kind: "restore-blocked",
          paths: rewrites.map(({ base }) => base.path),
          message: "The notes changed.",
        });
      }

      documents.set(target, item.markdownLf);
      item.restoration = operationId;

      return Result.succeed({
        target: snapshot(target, item.markdownLf),
        sources: sources.map(({ snapshot }) => snapshot),
      });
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

      for (const { changes } of draft.steps) {
        const edited = editSource(markdown, changes);

        if (!edited)
          return Result.fail({ kind: "invalid-request", message: "Invalid draft changes." });

        markdown = edited.markdownLf;
      }

      write(draft.path, markdown);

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
    async applyConflictChoice() {
      return Result.fail({ kind: "invalid-request", message: "That conflict is unavailable." });
    },
    async openLast() {
      return restore;
    },
    async chooseAndOpen() {
      return Result.isSuccess(restore) && Option.isSome(restore.value)
        ? Result.succeed(Option.none())
        : Result.succeed(Option.some(campaign));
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

      return Result.succeed(snapshot(path, markdownLf));
    },
  };
}

export const glassStationNotes = campaign.notes;
