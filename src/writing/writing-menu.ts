import type { EditorMenuAction } from "./editor/editor-menu";
import type { NativeGoCommand } from "./navigation/go-command";
import type { CampaignKey } from "../workspace/campaign-workspace";

type Subscribe<Value> = (run: (value: Value) => void) => Promise<() => void>;

export type WritingMenuSubscriptions = {
  subscribeToCheckUpdate?: Subscribe<void>;
  subscribeToNewNote?: Subscribe<void>;
  subscribeToExportPdf?: Subscribe<void>;
  subscribeToOpenFolder?: Subscribe<void>;
  subscribeToOpenRecent?: Subscribe<CampaignKey>;
  subscribeToToggleRail?: Subscribe<void>;
  subscribeToToggleReading?: Subscribe<void>;
  subscribeToClose?: Subscribe<void>;
  subscribeToGo?: Subscribe<NativeGoCommand>;
  subscribeToEditorMenu?: Subscribe<EditorMenuAction>;
  subscribeToUndo?: Subscribe<void>;
  subscribeToRedo?: Subscribe<void>;
};

type WritingMenuActions = {
  go: (command: NativeGoCommand) => void;
  openFolder: (recent?: CampaignKey) => void;
  newNote: () => void;
  exportPdf: () => void;
  toggleRail: () => void;
  toggleReading: () => void;
  close: () => void;
  checkUpdate: () => void;
  edit: (action: EditorMenuAction) => void;
  undo: () => void;
  redo: () => void;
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
  const commands: [Subscribe<void> | undefined, () => void][] = [
    [menu.subscribeToOpenFolder, actions.openFolder],
    [menu.subscribeToNewNote, actions.newNote],
    [menu.subscribeToExportPdf, actions.exportPdf],
    [menu.subscribeToToggleRail, actions.toggleRail],
    [menu.subscribeToToggleReading, actions.toggleReading],
    [menu.subscribeToClose, actions.close],
    [menu.subscribeToCheckUpdate, actions.checkUpdate],
    [menu.subscribeToUndo, actions.undo],
    [menu.subscribeToRedo, actions.redo],
  ];

  const subscriptions = [
    menu.subscribeToGo?.(actions.go),
    menu.subscribeToOpenRecent?.(actions.openFolder),
    ...commands.map(([subscribe, run]) => subscribe?.(run)),
    menu.subscribeToEditorMenu?.(actions.edit),
  ];

  return () => unsubscribeFromMenu(subscriptions);
}
