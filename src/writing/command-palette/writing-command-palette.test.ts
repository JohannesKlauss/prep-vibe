import { expect, it, vi } from "vitest";
import type { DiceRequest } from "../dice/dice-roll";
import { rollDiceCommand } from "../dice/roll-dice-command";
import { writingCommandPalette } from "./writing-command-palette.svelte";

it("keeps the palette open without effects until the current view submits a valid command", async () => {
  const { palette, currentView, afterClose, restoreFocus, roll, teardown } = setup();
  await palette.toggle();
  const missing = currentView();

  await palette.submit(missing, "roll-dice");
  palette.setQuery("roll apples");
  await palette.submit(currentView(), "roll-dice");
  palette.setQuery("2d20+2");
  await palette.submit(currentView(), "roll-dice");
  palette.setQuery("d100");
  const ready = currentView();
  expect(ready.rows).toMatchObject([{ label: "Roll d100", kind: "ready" }]);
  await palette.submit(ready, "unknown");
  await palette.submit(missing, "roll-dice");

  expect(currentView()).toBe(ready);
  expect(afterClose).not.toHaveBeenCalled();
  expect(restoreFocus).not.toHaveBeenCalled();
  expect(roll).not.toHaveBeenCalled();

  const accepted = palette.submit(ready, "roll-dice");
  await palette.submit(ready, "roll-dice");
  expect(palette.view).toBeUndefined();
  expect(restoreFocus).not.toHaveBeenCalled();
  expect(roll).not.toHaveBeenCalled();
  teardown.resolve();
  await accepted;

  expect(afterClose).toHaveBeenCalledTimes(1);
  expect(restoreFocus).toHaveBeenCalledTimes(1);
  expect(roll).toHaveBeenCalledExactlyOnceWith({ count: 1, sides: 100 });
  expect(restoreFocus).toHaveBeenCalledBefore(roll);
});

it("rejects a ready row from an earlier palette session", async () => {
  const { palette, currentView, afterClose, roll, teardown } = setup();
  await palette.toggle();
  palette.setQuery("roll 2d20");
  const previous = currentView();
  teardown.resolve();
  await palette.dismiss();
  await palette.toggle();
  palette.setQuery("roll 2d20");

  await palette.submit(previous, "roll-dice");

  expect(palette.view?.query).toBe("roll 2d20");
  expect(afterClose).toHaveBeenCalledTimes(1);
  expect(roll).not.toHaveBeenCalled();
});

it.each(["workspace", "transition", "overlay"] as const)(
  "drops a pending command and focus restoration if the %s changes during teardown",
  async (change) => {
    const { palette, currentView, restoreFocus, roll, teardown, owner } = setup();
    await palette.toggle();
    palette.setQuery("roll 2d20");
    const accepted = palette.submit(currentView(), "roll-dice");

    Object.assign(
      owner,
      {
        workspace: { workspace: "B" },
        transition: { transition: 1 },
        overlay: { canOpen: false },
      }[change],
    );
    teardown.resolve();
    await accepted;

    expect(restoreFocus).not.toHaveBeenCalled();
    expect(roll).not.toHaveBeenCalled();
  },
);

it("discards an accepted command if restoring focus opens another overlay", async () => {
  const { palette, currentView, restoreFocus, roll, teardown, owner } = setup();
  restoreFocus.mockImplementation(() => {
    owner.canOpen = false;
  });
  await palette.toggle();
  palette.setQuery("roll 2d20");
  teardown.resolve();

  await palette.submit(currentView(), "roll-dice");

  expect(restoreFocus).toHaveBeenCalledTimes(1);
  expect(roll).not.toHaveBeenCalled();
});

function setup() {
  const owner = { workspace: "A", transition: 0, canOpen: true };
  const roll = vi.fn<(request: DiceRequest) => void>();
  const teardown = deferredClose();
  const afterClose = vi.fn(() => teardown.promise);
  const restoreFocus = vi.fn<() => void>();

  const palette = writingCommandPalette([rollDiceCommand(roll)], {
    workspace: () => owner.workspace,
    transition: () => owner.transition,
    canOpen: () => owner.canOpen,
    captureFocus: () => undefined,
    restoreFocus,
    afterClose,
  });

  function currentView() {
    if (!palette.view) throw new Error("Expected an open command palette.");

    return palette.view;
  }

  return { palette, currentView, roll, teardown, afterClose, restoreFocus, owner };
}

function deferredClose() {
  let resolve!: () => void;

  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });

  return { promise, resolve };
}
