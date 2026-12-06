import type { EditorMenuAction } from "./editor-menu";
import type { GoCommand } from "./go-command";

type Subscribe<Value> = (run: (value: Value) => void) => Promise<() => void>;

export type WritingMenuSubscriptions = {
  subscribeToCheckUpdate?: Subscribe<void>;
  subscribeToNewNote?: Subscribe<void>;
  subscribeToOpenFolder?: Subscribe<void>;
  subscribeToToggleRail?: Subscribe<void>;
  subscribeToToggleReading?: Subscribe<void>;
  subscribeToClose?: Subscribe<void>;
  subscribeToGo?: Subscribe<GoCommand>;
  subscribeToEditorMenu?: Subscribe<EditorMenuAction>;
};

type WritingMenuActions = {
  go(command: GoCommand): void;
  openFolder(): void;
  newNote(): void;
  toggleRail(): void;
  toggleReading(): void;
  close(): void;
  checkUpdate(): void;
  edit(action: EditorMenuAction): void;
};

function unsubscribeFromMenu(subscriptions: readonly (Promise<() => void> | undefined)[]) {
  for (const subscription of subscriptions) {
    void subscription?.then((unsubscribe) => unsubscribe());
  }
}

export function subscribeToWritingMenu(
  menu: WritingMenuSubscriptions,
  actions: WritingMenuActions,
) {
  const subscriptions = [
    menu.subscribeToGo?.((command) => actions.go(command)),
    menu.subscribeToOpenFolder?.(() => actions.openFolder()),
    menu.subscribeToNewNote?.(() => actions.newNote()),
    menu.subscribeToToggleRail?.(() => actions.toggleRail()),
    menu.subscribeToToggleReading?.(() => actions.toggleReading()),
    menu.subscribeToClose?.(() => actions.close()),
    menu.subscribeToCheckUpdate?.(() => actions.checkUpdate()),
    menu.subscribeToEditorMenu?.((action) => actions.edit(action)),
  ];

  return () => unsubscribeFromMenu(subscriptions);
}
