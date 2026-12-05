import { Result } from "@praha/byethrow";
import type { AppUpdate, UpdateCheck, UpdateError, UpdateOffer } from "./tauri-update";

export type UpdateStage = "available" | "downloading" | "ready" | "installing" | "restarting";

export type UpdateFeedback = { message: string; action?: "check" | "download" };

type UpdateHost = {
  getAppUpdate(): AppUpdate | undefined;
  isClosing(): boolean;
  revealInRail(): boolean;
  closeOverlay(): void;
  beginInstallation(): boolean;
  flushForInstallation(): Promise<boolean>;
  finishInstallation(): void;
};

const expiredOffer: UpdateFeedback = {
  message: "This update offer expired. Check for the current version.",
  action: "check",
};

function downloadFeedback(error: UpdateError): UpdateFeedback {
  if (error.kind === "stale-offer") return expiredOffer;

  return {
    message:
      error.kind === "verification-failed"
        ? "Couldn’t verify this update. Try downloading it again."
        : "Couldn’t download the update. Check your connection and try again.",
    action: "download",
  };
}

function installFeedback(error: UpdateError): UpdateFeedback {
  const recoveryPath =
    error.kind === "previous-app-retained" ? ` The previous app is at ${error.path}.` : "";

  return {
    message: `Couldn’t replace Prep Vibe.${recoveryPath} Download the DMG from Prep Vibe’s GitHub Releases to install it manually.`,
  };
}

export function appUpdateControls(host: UpdateHost) {
  let offer = $state<UpdateOffer>();
  let stage = $state<UpdateStage>("available");
  let feedback = $state<UpdateFeedback>();
  let open = $state(false);
  let checkFeedback = $state<UpdateFeedback>();
  let pendingCheck: ReturnType<AppUpdate["check"]> | undefined;

  function revealUpdate() {
    checkFeedback = undefined;

    if (!host.revealInRail()) open = true;
  }

  function showCheckStatus(status: UpdateFeedback) {
    host.closeOverlay();
    checkFeedback = status;
  }

  function showOffer(next: UpdateOffer) {
    if (offer?.id === next.id) return;

    offer = next;
    stage = "available";
    feedback = undefined;
  }

  async function check(source: "launch" | "menu") {
    const app = host.getAppUpdate();

    if (!app || host.isClosing()) return;

    if (stage === "downloading" && offer) {
      if (source === "menu") revealUpdate();

      return;
    }

    const pending = (pendingCheck ??= app.check());
    const result = await pending;

    if (pending === pendingCheck) pendingCheck = undefined;

    if (Result.isFailure(result)) {
      if (source === "menu") {
        showCheckStatus({
          message: "Couldn’t check for updates. Check your connection and try again.",
          action: "check",
        });
      }

      return;
    }

    applyCheckResult(result.value, source);
  }

  function applyCheckResult(result: UpdateCheck, source: "launch" | "menu") {
    switch (result.kind) {
      case "available":
        showOffer(result.offer);

        if (source === "menu") revealUpdate();
        break;
      case "current":
        open = false;
        offer = undefined;

        if (source === "menu") {
          showCheckStatus({ message: `Prep Vibe ${result.version} is up to date.` });
        }

        break;
      case "disabled":
        break;
    }
  }

  async function activate() {
    const app = host.getAppUpdate();

    if (host.isClosing() || pendingCheck) return;

    if (!app || !offer) return;

    checkFeedback = undefined;
    open = true;

    if (stage !== "available") return;

    feedback = undefined;
    stage = "downloading";
    const downloaded = await app.download(offer.id);

    if (Result.isSuccess(downloaded)) {
      stage = "ready";
    } else {
      stage = "available";
      feedback = downloadFeedback(downloaded.error);
    }
  }

  function handleInstallError(error: UpdateError) {
    if (error.kind === "stale-offer") {
      stage = "available";
      feedback = expiredOffer;
    } else {
      feedback = installFeedback(error);
    }
  }

  async function install() {
    const app = host.getAppUpdate();

    if (stage !== "ready" || pendingCheck) return;

    if (!app || !offer) return;

    if (!host.beginInstallation()) {
      feedback = { message: "Finish the current editor action, then try installing again." };

      return;
    }

    const { id } = offer;
    stage = "installing";
    feedback = undefined;

    try {
      if (!(await host.flushForInstallation())) {
        open = false;
        host.closeOverlay();

        return;
      }

      const installed = await app.install(id);

      if (Result.isSuccess(installed)) {
        stage = "restarting";
      } else {
        handleInstallError(installed.error);
      }
    } finally {
      finishInstallation();
    }
  }

  function finishInstallation() {
    if (stage === "restarting") return;

    if (stage === "installing") stage = "ready";

    host.finishInstallation();
  }

  return {
    get offer() {
      return offer;
    },
    get stage() {
      return stage;
    },
    get feedback() {
      return feedback;
    },
    get open() {
      return open;
    },
    get checkFeedback() {
      return checkFeedback;
    },
    check,
    activate,
    install,
    dismiss() {
      open = false;
    },
    dismissCheckStatus() {
      checkFeedback = undefined;
    },
  };
}
