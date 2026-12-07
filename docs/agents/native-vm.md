# Shared macOS test VM

Install Tart and provision the guest once on the Apple Silicon Mac that runs the agents. The setup downloads about 25 GiB and uses the repo’s pinned Node, pnpm and Rust versions in the guest.

```sh
brew install openai/tools/tart
pnpm native:vm setup
```

Worktrees under the same macOS account share the `prep-vibe-native` VM. Each job syncs the tracked files and unignored new files from its worktree and retains the guest’s dependency and build caches. A host-wide lock for that account queues jobs from other worktrees. The runner starts the VM without a host window, waits for the guest desktop, and shuts it down when the job ends.

| Command                              | Use                                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `pnpm check:native:all`              | Run both builds, the native checks and the WKWebView suite. Pre-push runs this command.                                 |
| `pnpm test:native`                   | Build and run the WKWebView test bundle. Pass WebdriverIO options after `--` to select tests.                           |
| `pnpm native:vm app`                 | Build and open the ordinary Prep Vibe bundle in the guest. The session ends when the app quits or you stop the command. |
| `pnpm native:vm run -- pnpm dev:app` | Run the Tauri development app on the guest desktop.                                                                     |
| `pnpm native:vm run -- <command>`    | Run another foreground build or validation command in the guest worktree.                                               |
| `pnpm native:vm status`              | Inspect the shared VM’s status.                                                                                         |

Use a second terminal in the **same worktree** while an `app` or `run` session is active.

```sh
pnpm native:vm screenshot
pnpm native:vm record 10
pnpm native:vm exec -- sw_vers
```

Each job prints its local artifact directory under `.native-vm/`. The full suite saves a guest screenshot while reading the Glass Station session and attempts another screenshot after each failure. A passing filtered run can produce only a video if it omits that scenario. The video records fixture windows before they close. Capture warnings appear in `run.log`. The regular bundle keeps its preferences inside this shared guest, so use a synthetic campaign for interactive validation.

## Guest screen permission

The first recording during setup can show a Screen Recording prompt inside the guest. From a second terminal in the same worktree, use `pnpm native:vm screenshot` to locate the **Allow** button. Set `x` and `y` to its position as fractions of the screenshot width and height, then click it inside the guest.

```sh
pnpm native:vm exec -- /usr/bin/env "PREP_VIBE_CLICK_X=$x" "PREP_VIBE_CLICK_Y=$y" /usr/bin/swift -e '
import CoreGraphics
import Foundation
let env = ProcessInfo.processInfo.environment
guard let x = env["PREP_VIBE_CLICK_X"].flatMap(Double.init),
      let y = env["PREP_VIBE_CLICK_Y"].flatMap(Double.init),
      (0...1).contains(x), (0...1).contains(y) else { exit(1) }
let screen = CGDisplayBounds(CGMainDisplayID())
let point = CGPoint(x: screen.minX + screen.width * x, y: screen.minY + screen.height * y)
for type: CGEventType in [.leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point,
            mouseButton: .left)?.post(tap: .cghidEventTap)
}
'
```

## VM recovery

If a job fails to start the guest, inspect its `tart.log`. Tart needs the macOS account’s unlocked login keychain to start a VM. If a force-stopped runner left the VM running, confirm the prior job has ended, then run `tart stop prep-vibe-native` before retrying. [Tart keychain troubleshooting](https://tart.run/faq/#headless-machines)
