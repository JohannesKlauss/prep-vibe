import { toggleReading } from "./webdriver-fixture.mjs";
import { captureTestArtifact } from "./wdio.conf.mjs";

export function registerStickyHeadingsTest() {
  it("keeps the scrolled section heading visible in writing and reading modes", async () => {
    const note = $("button=Signal at Glass Station");
    const active = ".editor-session:not([inert])";
    const sticky = `${active} .sticky-heading`;
    const preview = $(`${active} .note-preview`);

    async function verifyHeadings(viewport, screenshot) {
      const scroller = `${active} ${viewport}`;

      const scrollToTop = () =>
        browser.execute((selector) => document.querySelector(selector).scrollTo(0, 0), scroller);

      await $(scroller).waitForDisplayed();
      await scrollToTop();
      await expect($(sticky)).not.toExist();

      for (const title of ["Relay Record 002", "Relay Record 003"]) {
        const jump = $(`${active} button[aria-label="Jump to ${title}"]`);
        await jump.click();
        await expect(jump).toHaveAttribute("aria-current", "location");
        await browser.execute(
          (selector) => document.querySelector(selector).scrollBy(0, 90),
          scroller,
        );
        await browser.waitUntil(
          () =>
            browser.execute(
              (labelSelector, viewportSelector, title) => {
                const label = document.querySelector(labelSelector);
                const viewport = document.querySelector(viewportSelector);

                if (label?.textContent !== title) return false;

                const bounds = label.getBoundingClientRect();

                return bounds.height > 0 && bounds.bottom <= viewport.getBoundingClientRect().top;
              },
              sticky,
              scroller,
              title,
            ),
          { timeoutMsg: `Expected ${title} to stay visible above ${viewport}.` },
        );
      }

      captureTestArtifact(screenshot);
      await scrollToTop();
      await expect($(sticky)).not.toExist();
    }

    await note.click();
    await expect(note).toHaveAttribute("aria-current", "true");
    const startedInReading = await preview.isDisplayed();

    if (startedInReading) await toggleReading();

    await verifyHeadings(".cm-scroller", "sticky-heading-writing.png");
    await toggleReading();
    await verifyHeadings(".note-preview", "sticky-heading-reading.png");

    if (!startedInReading) await toggleReading();
  });
}
