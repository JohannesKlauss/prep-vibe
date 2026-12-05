import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type {
  CampaignWorkspace,
  EditStep,
  NotePath,
  Snapshot,
  WorkspaceHandle,
} from "./campaign-workspace";
import {
  mapReturnPoint,
  restoreFailed,
  type CapturedReturnPoint,
  type GoCommand,
  type NavigationError,
  type ReturnPoint,
} from "./go-command";

type GoEditor = {
  captureReturnPoint(): CapturedReturnPoint | undefined;
  restoreReturnPoint(point: ReturnPoint): Result.ResultAsync<void, NavigationError> | undefined;
  focusReturnPoint(point: ReturnPoint): boolean;
  insertTypedText(text: string): boolean;
  focus(): void;
};

type GoLocation<Session> = {
  session: Session;
  editor: GoEditor;
  handle: WorkspaceHandle;
  workspace: Pick<CampaignWorkspace, "readNote" | "openDraft">;
  target?: NotePath;
};

type ReturnSession<Session> = {
  session: Session;
  position: CapturedReturnPoint;
  edits: EditStep[];
};

type GoDestination<Session> =
  | { kind: "live"; session: Session }
  | { kind: "snapshot"; snapshot: Snapshot };

type ReturnAttempt = { destination: GoEditor; text: string };

export type GoView<Session> = {
  running: boolean;
  canReturn: boolean;
  parkedSessions: readonly Session[];
  retainedText: string;
};

type Outcome = Result.Result<void, NavigationError>;

type GoEvent<Session> =
  | { kind: "started" }
  | { kind: "changed"; view: GoView<Session> }
  | { kind: "outcome"; outcome: Outcome }
  | { kind: "return-settled"; typingStayed: boolean };

type GoHost<Session> = {
  current(): GoLocation<Session> | undefined;
  findEditor(session: Session): GoEditor | undefined;
  flushBeforeLeaving(): Promise<boolean>;
  findSession(path: NotePath): Session | undefined;
  showLinkedNote(destination: GoDestination<Session>): Promise<void>;
  showSession(session: Session): void;
  report(event: GoEvent<Session>): void;
};

function isModifierKey(key: string) {
  return ["Alt", "AltGraph", "Control", "Meta", "Shift"].includes(key);
}

function typesText(event: KeyboardEvent) {
  if (Array.from(event.key).length !== 1 || event.metaKey) {
    return false;
  }

  return !event.ctrlKey || event.getModifierState("AltGraph");
}

function textToBuffer(event: InputEvent) {
  const plainInsertion = event.inputType === "insertText" && !event.isComposing;

  return event.cancelable && plainInsertion ? event.data : undefined;
}

function hasGoModifier(event: KeyboardEvent, isMac: boolean) {
  const primary = isMac ? event.metaKey : event.ctrlKey;
  const secondary = isMac ? event.ctrlKey : event.metaKey;

  return primary && !secondary && !event.altKey;
}

export function keyboardGoCommand(event: KeyboardEvent, isMac: boolean): GoCommand | undefined {
  if (event.key !== "Enter" || event.isComposing) {
    return undefined;
  }

  const command = event.shiftKey ? "return" : "follow";

  return hasGoModifier(event, isMac) ? command : undefined;
}

async function openLinkedDraft<Session>(current: GoLocation<Session>, target: NotePath) {
  const { handle, workspace } = current;
  const read = await workspace.readNote(handle, target);

  if (Result.isFailure(read)) {
    return read;
  }

  // Opening the draft registers the editable revision and checks local recovery.
  const opened = await workspace.openDraft(handle, read.value.path);

  if (Result.isFailure(opened)) {
    return opened;
  }

  if (opened.value.kind === "needs-review") {
    return Result.fail({
      kind: "note-unavailable",
      message: "Open the linked note from the Notes Rail to review its recovered changes.",
    } satisfies NavigationError);
  }

  return Result.succeed(opened.value.snapshot);
}

function failedCommand(command: GoCommand): Outcome {
  return command === "return"
    ? restoreFailed()
    : Result.fail({
        kind: "note-unavailable",
        message: "Prep Vibe couldn’t open the linked note.",
      });
}

export class GoNavigation<Session extends object> {
  private origin?: ReturnSession<Session>;
  private transitionSession?: Session;
  private following?: ReturnSession<Session>;
  private returning?: ReturnAttempt;
  private retainedText = "";
  private running = false;

  constructor(private readonly host: GoHost<Session>) {}

  view(): GoView<Session> {
    const parkedSessions: Session[] = [];

    if (this.origin) {
      parkedSessions.push(this.origin.session);
    }

    if (this.transitionSession) {
      parkedSessions.push(this.transitionSession);
    }

    return {
      running: this.running,
      canReturn: !!this.origin,
      parkedSessions,
      retainedText: this.retainedText,
    };
  }

  private publish() {
    this.host.report({ kind: "changed", view: this.view() });
  }

  clearReturn() {
    this.origin = undefined;
    this.publish();
  }

  dismissRetainedText() {
    this.retainedText = "";
    this.publish();
  }

  isReturning() {
    return this.returning !== undefined;
  }

  recordEdit(session: Session, step: EditStep) {
    if (this.following?.session === session) {
      this.following.edits.push(step);
    }

    if (this.origin?.session === session) {
      this.origin.edits.push(step);
    }

    this.interruptReturn();
  }

  private settleReturn(attempt: ReturnAttempt, target: GoEditor) {
    if (this.returning !== attempt) {
      return;
    }

    this.returning = undefined;
    let typingStayed = false;

    if (attempt.text) {
      if (target.insertTypedText(attempt.text)) {
        typingStayed = target === attempt.destination;
      } else {
        this.retainedText += attempt.text;
        this.publish();
      }
    }

    this.host.report({ kind: "return-settled", typingStayed });
  }

  interruptReturn = () => {
    const attempt = this.returning;

    if (attempt) {
      this.settleReturn(attempt, attempt.destination);
    }
  };

  handleReturnKey = (event: KeyboardEvent) => {
    if (!this.returning || isModifierKey(event.key)) {
      return;
    }

    if (!typesText(event)) {
      this.interruptReturn();
    }
  };

  bufferReturnInput = (event: InputEvent) => {
    const attempt = this.returning;

    if (!attempt) {
      return;
    }

    const text = textToBuffer(event);

    if (text) {
      attempt.text += text;
      event.preventDefault();
    } else {
      this.interruptReturn();
    }
  };

  private stillCurrent(current: GoLocation<Session>) {
    const latest = this.host.current();

    return latest?.session === current.session ? latest : undefined;
  }

  private async resolveDestination(
    current: GoLocation<Session>,
    target: NotePath,
  ): Result.ResultAsync<GoDestination<Session>, NavigationError> {
    const live = this.host.findSession(target);

    if (live) {
      return Result.succeed({ kind: "live", session: live });
    }

    const opened = await openLinkedDraft(current, target);

    return Result.map((snapshot: Snapshot): GoDestination<Session> => ({
      kind: "snapshot",
      snapshot,
    }))(opened);
  }

  private async follow(
    current: GoLocation<Session>,
    target: NotePath,
  ): Promise<Outcome | undefined> {
    const position = current.editor.captureReturnPoint();

    if (!position) {
      return undefined;
    }

    const origin: ReturnSession<Session> = {
      session: current.session,
      position,
      edits: [],
    };

    this.following = origin;
    const destination = await this.resolveDestination(current, target);

    if (Result.isFailure(destination)) {
      return destination;
    }

    if (!this.stillCurrent(current) || !(await this.host.flushBeforeLeaving())) {
      return Result.succeed(undefined);
    }

    if (!this.stillCurrent(current)) {
      return Result.succeed(undefined);
    }

    this.following = undefined;
    this.transitionSession =
      destination.value.kind === "live" ? destination.value.session : undefined;
    this.origin = origin;
    this.publish();
    await this.host.showLinkedNote(destination.value);

    return Result.succeed(undefined);
  }

  private activateOrigin(
    origin: ReturnSession<Session>,
    current: GoLocation<Session>,
    editor: GoEditor,
    point: ReturnPoint,
  ) {
    this.transitionSession = current.session;
    this.publish();
    let focused = false;

    try {
      this.host.showSession(origin.session);
      focused = editor.focusReturnPoint(point);

      return focused;
    } finally {
      if (focused) {
        this.origin = undefined;
      } else {
        this.host.showSession(current.session);
        current.editor.focus();
      }

      this.transitionSession = undefined;
      this.publish();
    }
  }

  private currentAttempt(attempt: ReturnAttempt, current: GoLocation<Session>) {
    return this.returning === attempt ? this.stillCurrent(current) : undefined;
  }

  private async returnToOrigin(origin: ReturnSession<Session>, current: GoLocation<Session>) {
    const mapped = mapReturnPoint(origin.position, origin.edits);
    const editor = this.host.findEditor(origin.session);

    if (Option.isNone(mapped) || !editor) {
      return restoreFailed();
    }

    const attempt = { destination: current.editor, text: "" };
    let inputEditor = current.editor;
    this.returning = attempt;

    try {
      if (!(await this.host.flushBeforeLeaving()) || !this.currentAttempt(attempt, current)) {
        return Result.succeed(undefined);
      }

      const restored = (await editor.restoreReturnPoint(mapped.value)) ?? restoreFailed();

      if (Result.isFailure(restored)) {
        return restored;
      }

      const latest = this.currentAttempt(attempt, current);

      if (!latest) {
        return Result.succeed(undefined);
      }

      if (!this.activateOrigin(origin, latest, editor, mapped.value)) {
        return restoreFailed();
      }

      inputEditor = editor;

      return restored;
    } finally {
      this.settleReturn(attempt, inputEditor);
    }
  }

  async run(command: GoCommand) {
    if (this.running) {
      return;
    }

    const current = this.host.current();

    if (!current) {
      return;
    }

    const { target } = current;
    const origin = this.origin;

    const go =
      command === "follow"
        ? target && (() => this.follow(current, target))
        : origin && (() => this.returnToOrigin(origin, current));

    if (!go) {
      return;
    }

    this.running = true;
    this.publish();
    this.host.report({ kind: "started" });

    try {
      const outcome = await go();

      if (outcome) {
        this.host.report({ kind: "outcome", outcome });
      }
    } catch {
      this.host.report({ kind: "outcome", outcome: failedCommand(command) });
    } finally {
      this.following = undefined;
      this.transitionSession = undefined;
      this.running = false;
      this.publish();
    }
  }
}
