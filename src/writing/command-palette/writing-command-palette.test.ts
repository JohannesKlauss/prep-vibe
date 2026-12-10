import { Result } from "@praha/byethrow";
import { expect, it, vi } from "vitest";
import type { PaletteCommand } from "./command-palette";
import { writingCommandPalette } from "./writing-command-palette.svelte";

it("keeps the palette open without effects until the current view submits a valid command", async () => {
  const { palette, currentView, afterClose, restoreFocus, roll, teardown } = setup();
  await palette.toggle();
  const missing = currentView();

  await palette.submit(missing, "roll");
  palette.setQuery("roll apples");
  await palette.submit(currentView(), "roll");
  palette.setQuery("roll 2d20");
  const ready = currentView();
  await palette.submit(ready, "unknown");
  await palette.submit(missing, "roll");

  expect(currentView()).toBe(ready);
  expect(afterClose).not.toHaveBeenCalled();
  expect(restoreFocus).not.toHaveBeenCalled();
  expect(roll).not.toHaveBeenCalled();

  const accepted = palette.submit(ready, "roll");
  await palette.submit(ready, "roll");
  expect(palette.view).toBeUndefined();
  expect(restoreFocus).not.toHaveBeenCalled();
  expect(roll).not.toHaveBeenCalled();
  teardown.resolve();
  await accepted;

  expect(afterClose).toHaveBeenCalledTimes(1);
  expect(restoreFocus).toHaveBeenCalledTimes(1);
  expect(roll).toHaveBeenCalledExactlyOnceWith({ count: 2, sides: 20 });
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

  await palette.submit(previous, "roll");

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
    const accepted = palette.submit(currentView(), "roll");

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

  await palette.submit(currentView(), "roll");

  expect(restoreFocus).toHaveBeenCalledTimes(1);
  expect(roll).not.toHaveBeenCalled();
});

type Dice = { count: number; sides: number };

function setup() {
  const owner = { workspace: "A", transition: 0, canOpen: true };
  const roll = vi.fn<(dice: Dice) => void>();
  const teardown = deferredClose();
  const afterClose = vi.fn(() => teardown.promise);
  const restoreFocus = vi.fn<() => void>();

  const rollCommand: PaletteCommand = {
    id: "roll",
    label: "Roll Dice",
    kind: "arguments",
    verb: "roll",
    usage: "roll 2d20",
    prepare(raw) {
      if (raw === "2d20") return Result.succeed({ run: () => roll({ count: 2, sides: 20 }) });

      if (!raw) {
        return Result.fail({ kind: "missing-arguments", message: "Enter a dice expression." });
      }

      return Result.fail({ kind: "invalid-arguments", message: "Invalid dice expression." });
    },
  };

  const palette = writingCommandPalette([rollCommand], {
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
