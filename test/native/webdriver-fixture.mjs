import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { Key, remote } from "webdriverio";
import { application } from "./wdio.conf.mjs";

export async function toggleReading(client = browser) {
  await client.keys([Key.Command, Key.Shift, "E"]);
}

export function fixtureDirectory() {
  const fixture = process.env.PREP_VIBE_NATIVE_TEST_DIR;

  if (!fixture) {
    throw new Error("Missing isolated native test directory.");
  }

  return fixture;
}

export async function expectBytes(path, expected) {
  try {
    await browser.waitUntil(() => readFileSync(path).equals(Buffer.from(expected)));
  } catch {
    const actual = readFileSync(path, "utf8");
    const editor = await $(".cm-content").getText();
    const alerts = await $$('[role="alert"]').map((alert) => alert.getText());

    throw new Error(
      `Expected bytes ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}. Editor: ${JSON.stringify(editor)}. Alerts: ${alerts.join(" ")}`,
    );
  }
}

export async function selectLines(
  anchorText,
  anchorOffset,
  { focusText = anchorText, focusOffset = anchorOffset, client = browser } = {},
) {
  await client.waitUntil(() =>
    client.execute(
      (text) =>
        [...document.querySelectorAll(".editor-session:not([inert]) .cm-line")].some(
          (line) => line.textContent === text,
        ),
      anchorText,
    ),
  );

  await client.execute((text) => {
    const line = [...document.querySelectorAll(".editor-session:not([inert]) .cm-line")].find(
      (item) => item.textContent === text,
    );

    line?.scrollIntoView({ block: "nearest" });
  }, anchorText);

  const [anchor, head] = await client.execute(
    (anchorText, anchorOffset, focusText, focusOffset) => {
      const content = document.querySelector(".editor-session:not([inert]) .cm-content");
      const lines = [...content.querySelectorAll(".cm-line")];

      const point = (text, offset) => {
        const line = lines.find((line) => line.textContent === text);
        const range = document.createRange();
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        let localOffset = offset;

        while (node && localOffset > node.length) {
          localOffset -= node.length;
          node = walker.nextNode();
        }

        range.setStart(node, localOffset);
        range.collapse(true);
        const rect = range.getBoundingClientRect();

        return { x: Math.round(rect.left), y: Math.ceil(rect.top + 1) };
      };

      return [point(anchorText, anchorOffset), point(focusText, focusOffset)];
    },
    anchorText,
    anchorOffset,
    focusText,
    focusOffset,
  );

  const pointer = client.action("pointer").move(anchor).down({ button: 0 });

  if (anchorText !== focusText || anchorOffset !== focusOffset) {
    pointer.move(head);
  }

  await pointer.up({ button: 0 }).perform();
}

export async function selection() {
  return browser.execute(() => {
    const selected = getSelection();

    return {
      anchor: selected.anchorNode?.textContent,
      head: selected.focusNode?.textContent,
      anchorOffset: selected.anchorOffset,
      headOffset: selected.focusOffset,
    };
  });
}

export async function clickTextEdge(selector, text, end = false) {
  const point = await browser.execute(
    (selector, text, end) => {
      const element = [...document.querySelectorAll(selector)].find(
        (element) => element.textContent === text,
      );

      const range = document.createRange();
      range.selectNodeContents(element);
      const { left, right, top, bottom } = range.getBoundingClientRect();

      return { x: Math.round(end ? right - 1 : left + 1), y: Math.round((top + bottom) / 2) };
    },
    selector,
    text,
    end,
  );

  await browser.action("pointer").move(point).down({ button: 0 }).up({ button: 0 }).perform();
}

export async function commandClick(client, selector) {
  const link = client.$(selector);
  await link.waitForDisplayed();
  // The embedded driver does not propagate key modifiers to pointer actions.
  await client.execute((selector) => {
    const target = document.querySelector(selector);

    for (const type of ["mousedown", "click"]) {
      target.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, metaKey: true }),
      );
    }
  }, selector);
}

export async function paste(flavors, client = browser) {
  await client.execute((representations) => {
    const data = new DataTransfer();

    for (const [mime, text] of Object.entries(representations)) {
      data.setData(mime, text);
    }

    document.activeElement.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, flavors);
}

export async function launchFixture(fixture, { offline = false } = {}) {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));

  // Keep the embedded WebDriver reachable while denying external network connections.
  const profile =
    '(version 1) (allow default) (deny network-outbound) (allow network-outbound (remote ip "localhost:*"))';

  const executable = offline ? "/usr/bin/sandbox-exec" : application;
  const args = offline ? ["-p", profile, application] : [];

  const child = spawn(executable, args, {
    env: {
      ...process.env,
      PREP_VIBE_NATIVE_TEST_DIR: fixture,
      TAURI_WEBDRIVER_PORT: String(port),
      WDIO_EMBEDDED_SERVER: "true",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  const exited = once(child, "exit");

  try {
    await Promise.race([
      browser.waitUntil(
        async () => {
          try {
            const response = await fetch(`http://127.0.0.1:${port}/status`, {
              signal: AbortSignal.timeout(1_000),
            });

            return (await response.json()).value.ready;
          } catch {
            return false;
          }
        },
        { timeout: 15_000, timeoutMsg: "The fixture's WebDriver server did not start." },
      ),
      exited.then(([code, signal]) => {
        throw new Error(
          `Fixture app exited before WebDriver was ready (code ${code}, signal ${signal}).`,
        );
      }),
    ]);

    const client = await remote({
      port,
      hostname: "127.0.0.1",
      capabilities: { browserName: "tauri" },
      connectionRetryCount: 0,
      logLevel: "warn",
    });

    await client.switchToWindow(await client.getWindowHandle());

    return { client, child, exited };
  } catch (error) {
    child.kill();
    await exited.catch(() => undefined);
    throw error;
  }
}
