import type { Campaign, NotePath } from "../workspace/campaign-workspace";
import type { DraftTarget } from "../drafts/draft";
import type { SourceRange } from "../authoring/pfm/pfm";
import type { EditorGoState } from "./editor/note-editor";
import type { EditingSession, NoteOpening } from "./writing-screen-types";

export class WritingScreenState {
  campaign = $state<Campaign>();
  commandHeld = $state(false);
  goState = $state.raw<EditorGoState>();
  readerJump = $state.raw<{ session: EditingSession; range: SourceRange }>();
  formatChoice = $state.raw<NoteOpening>();
  settlingSession = $state.raw<EditingSession>();
  tabFailure = $state.raw<{ path: NotePath; retry: () => void }>();
  exitBlocked = $state.raw<DraftTarget>();
  approvedDiscards = new Set<NotePath>();
  importError = $state("");
  formatHeading = $state<HTMLHeadingElement>();
  opening = $state(true);
  folderError = $state("");
  noteError = $state("");
  createError = $state("");
  savingAgain = $state(false);
  closeBlocked = $state(false);
  blockedMessage = $state("");
  changingCampaign = false;
  closing = $state(false);
  exiting = false;
  noteRequest = 0;
  noteTransitions = 0;
  documentPane!: HTMLElement;
  updateBlockedPath = $state<NotePath>();
}
