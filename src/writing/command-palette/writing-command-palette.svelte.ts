import { resolveCommands, type PaletteCommand, type PaletteRow } from "./command-palette";

export type PaletteView = {
  readonly query: string;
  readonly rows: readonly PaletteRow[];
};

type PaletteHost<Workspace> = {
  workspace(): Workspace | undefined;
  transition(): number;
  canOpen(): boolean;
  captureFocus(): HTMLElement | undefined;
  restoreFocus(origin: HTMLElement | undefined): void;
  afterClose(): Promise<void>;
};

type Origin<Workspace> = {
  workspace: Workspace;
  transition: number;
  element: HTMLElement | undefined;
};

type PaletteSession<Workspace> = {
  origin: Origin<Workspace>;
} & ({ kind: "open"; view: PaletteView } | { kind: "closing" });

export function writingCommandPalette<Workspace>(
  commands: readonly PaletteCommand[],
  host: PaletteHost<Workspace>,
) {
  let session = $state.raw<PaletteSession<Workspace>>();

  function canRestore(origin: Origin<Workspace>) {
    return (
      host.workspace() === origin.workspace &&
      host.transition() === origin.transition &&
      host.canOpen()
    );
  }

  async function close(origin: Origin<Workspace>, run?: () => void) {
    const closing = { kind: "closing", origin } as const;
    session = closing;

    try {
      await host.afterClose();

      if (session !== closing || !canRestore(origin)) return;

      host.restoreFocus(origin.element);

      if (session === closing && canRestore(origin)) run?.();
    } finally {
      if (session === closing) session = undefined;
    }
  }

  function viewFor(query: string): PaletteView {
    return { query, rows: resolveCommands(commands, query) };
  }

  async function dismiss() {
    if (session?.kind === "open") await close(session.origin);
  }

  async function toggle(element?: HTMLElement) {
    if (session?.kind === "open") return dismiss();

    const workspace = host.workspace();

    if (workspace === undefined || !host.canOpen()) return;

    session = {
      kind: "open",
      origin: {
        workspace,
        transition: host.transition(),
        element: element ?? host.captureFocus(),
      },
      view: viewFor(""),
    };
  }

  function setQuery(query: string) {
    if (session?.kind !== "open" || session.view.query === query) return;

    session = { ...session, view: viewFor(query) };
  }

  async function submit(view: PaletteView, id: string) {
    const open = session;

    if (open?.kind !== "open" || open.view !== view) return;

    if (!canRestore(open.origin)) return;

    const row = resolveCommands(commands, view.query).find((candidate) => candidate.id === id);

    if (row?.kind === "ready") await close(open.origin, row.run);
  }

  return {
    get view() {
      return session?.kind === "open" ? session.view : undefined;
    },
    toggle,
    setQuery,
    submit,
    dismiss,
    invalidate() {
      session = undefined;
    },
  };
}
