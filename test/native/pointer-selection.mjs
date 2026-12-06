import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pfmHeader } from "./draft-fixture.mjs";
import { launchFixture } from "./webdriver-fixture.mjs";

export function registerPointerSelectionSuite() {
  describe("pointer placement in WKWebView", () => {
    it("places clicks in a heading and opening prose rather than the blank line below", async () => {
      const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-heading-click-"));
      const campaign = join(fixture, "Glass Station");
      mkdirSync(campaign);
      writeFileSync(
        join(campaign, "Heading Click.md"),
        "---\ntype: faction\n---\n" +
          pfmHeader +
          "# Heading Click\n\n## First impression\nThe crew monitors the relay.\n\n## Places\n",
      );
      let app;

      try {
        app = await launchFixture(fixture);
        const { client } = app;
        const open = client.$("button=Open Campaign Folder…");
        await client.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");
        await open.click();
        await client.$("button=Heading Click").click();
        const heading = client.$('[role="heading"]=First impression');
        await heading.waitForDisplayed();

        const point = await client.execute(() => {
          const heading = [...document.querySelectorAll('.cm-line[role="heading"]')].find(
            (line) => line.textContent === "First impression",
          );

          const range = document.createRange();
          range.selectNodeContents(heading);
          const { left, top, height } = range.getBoundingClientRect();

          return { x: Math.round(left + 40), y: Math.round(top + height / 2) };
        });

        await client.action("pointer").move(point).down({ button: 0 }).up({ button: 0 }).perform();

        const selectedHeading = await client.execute(
          () => getSelection().focusNode?.parentElement?.closest('[role="heading"]')?.textContent,
        );

        expect(selectedHeading).toBe("First impression");
        await client.keys("X");
        await expect(client.$('[role="heading"]=First Ximpression')).toBeDisplayed();

        const prose = "The crew monitors the relay.";
        await client.$(`.cm-line=${prose}`).waitForDisplayed();

        const prosePoint = await client.execute((prose) => {
          const line = [...document.querySelectorAll(".cm-line")].find(
            (line) => line.textContent === prose,
          );

          const range = document.createRange();
          range.selectNodeContents(line);
          const { left, top, width, height } = range.getBoundingClientRect();

          return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) };
        }, prose);

        await client
          .action("pointer")
          .move(prosePoint)
          .down({ button: 0 })
          .up({ button: 0 })
          .perform();

        const selectedLine = await client.execute(
          () => getSelection().focusNode?.parentElement?.closest(".cm-line")?.textContent,
        );

        expect(selectedLine).toBe(prose);
      } finally {
        app?.child.kill();
        await app?.exited;
        rmSync(fixture, { recursive: true, force: true });
      }
    });
  });
}
