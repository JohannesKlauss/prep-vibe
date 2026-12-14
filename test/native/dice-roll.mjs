import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Key } from "webdriverio";
import { captureTestArtifact } from "./wdio.conf.mjs";
import { expectBytes, fixtureDirectory, selection, selectLines } from "./webdriver-fixture.mjs";

const spotlight = '[data-roll-style="spotlight"]';

async function settledDice() {
  await expect($(spotlight).$("[data-roll-total]")).toBeDisplayed();

  return browser.execute((selector) => {
    const active = document.querySelector(selector);
    const dice = [...active.querySelectorAll("[data-die-face]")];

    return {
      total: Number(active.querySelector("[data-roll-total]").textContent),
      labels: dice.map((die) => die.getAttribute("data-die-face")),
      canvasCount: active.querySelectorAll("canvas").length,
      fitsViewport: dice.every((die) => {
        const { top, bottom, left, right } = die.getBoundingClientRect();

        return top >= 0 && left >= 0 && bottom <= innerHeight && right <= innerWidth;
      }),
    };
  }, spotlight);
}

export function registerDiceRollSuite(openPalette) {
  it("rolls bare dice from the Command Palette without editing the note", async () => {
    const note = join(fixtureDirectory(), "Glass Station", "Sessions", "Signal Under Glass.md");
    const original = readFileSync(note);
    const editor = $(".editor-session:not([inert]) .cm-content");
    const query = () => $('input[role="combobox"][aria-label="Search commands"]');
    const announcement = $('[role="status"][data-dice-announcement]');

    await $("button=Signal Under Glass").click();
    await selectLines("Signal Under Glass", 8);
    await expect(editor).toBeFocused();
    await browser.waitUntil(async () => {
      const caret = await selection();

      return caret.head === "Signal Under Glass" && caret.headOffset > 0;
    });
    const originalText = await editor.getText();
    const originalSelection = await selection();

    await openPalette();
    await expect(query()).toBeFocused();
    await query().setValue("3d2+4d8+2");
    await expect($('[role="status"]=No matching commands.')).toBeDisplayed();
    await browser.keys(Key.Return);
    await expect(query()).toBeFocused();
    await expect($(spotlight)).not.toExist();

    await query().setValue("2d20");
    const chosen = () => $('.command-palette-result[aria-selected="true"]');
    await expect(chosen()).toHaveText(expect.stringContaining("Roll 2d20"));
    captureTestArtifact("dice-palette-preview.png");
    await chosen().click();
    await expect(query()).not.toExist();
    await expect(editor).toBeFocused();
    const ordinaryRoll = await settledDice();
    const values = ordinaryRoll.labels.map(Number);
    expect(values).toHaveLength(2);
    expect(ordinaryRoll.canvasCount).toBe(2);
    expect(values.every((value) => value >= 1 && value <= 20)).toBe(true);
    expect(ordinaryRoll.total).toBe(values[0] + values[1]);
    await expect(announcement).toHaveText(`Rolled 2d20. Result ${ordinaryRoll.total}.`);
    await expect($(spotlight)).not.toExist();

    await openPalette();
    await query().setValue("d100");
    await expect(chosen()).toHaveText(expect.stringContaining("Roll d100"));
    captureTestArtifact("percentile-palette-preview.png");
    await browser.keys(Key.Return);
    await expect(query()).not.toExist();
    await expect(editor).toBeFocused();
    const percentile = await settledDice();
    expect(percentile.labels).toEqual([
      expect.stringMatching(/^\d0$/),
      expect.stringMatching(/^\d$/),
    ]);
    expect(percentile.canvasCount).toBe(2);
    const [tens, units] = percentile.labels.map(Number);
    expect(percentile.total).toBe(tens + units || 100);
    await expect(announcement).toHaveText(`Rolled d100. Result ${percentile.total}.`);
    captureTestArtifact("spotlight-percentile.png");
    await expect($(spotlight)).not.toExist();
    await expect(announcement).toHaveText(`Rolled d100. Result ${percentile.total}.`);
    await expect(editor).toHaveText(originalText);
    expect(await selection()).toEqual(originalSelection);
    await expectBytes(note, original);
  });

  it("fits a full percentile pool inside the writing window", async () => {
    await $("button=Signal Under Glass").click();
    await openPalette();
    const query = $('input[role="combobox"][aria-label="Search commands"]');
    await expect(query).toBeFocused();
    await query.setValue("20d100");
    await browser.keys(Key.Return);

    const roll = await settledDice();
    expect(roll.labels).toHaveLength(40);
    expect(roll.canvasCount).toBe(40);

    const total = roll.labels.reduce((sum, label, index, labels) => {
      if (index % 2 !== 0) return sum;

      return sum + (Number(label) + Number(labels[index + 1]) || 100);
    }, 0);

    expect(roll.total).toBe(total);
    expect(roll.fitsViewport).toBe(true);
    await expect($(spotlight)).not.toExist();
  });
}
