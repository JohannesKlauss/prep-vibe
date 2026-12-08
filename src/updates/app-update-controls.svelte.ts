import { Result } from "@praha/byethrow";
import type { AppUpdate, UpdateCheck, UpdateError, UpdateOffer } from "./tauri-update";

type UpdateStage = "available" | "downloading" | "ready" | "installing" | "restarting";

type UpdateFeedback = { message: string; action?: "check" };

type UpdateHost = {
  getAppUpdate(): AppUpdate | undefined;
  isClosing(): boolean;
  revealInRail(): void;
  closeOverlay(): void;
  beginInstallation(): boolean;
  flushForInstallation(): Result.ResultAsync<void, { kind: "draft-blocked" }>;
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
  let progress = $state<number>();
  let checkFeedback = $state<UpdateFeedback>();
  let checking = $state(false);
  let manualCheck = false;
  const retryCheck = $derived(feedback?.action === "check");

  const canActivate = $derived(
    !host.isClosing() && !checking && (stage === "available" || stage === "ready"),
  );

  const label = $derived(
    {
      downloading:
        progress === undefined ? "Downloading update…" : `Downloading update… ${progress}%`,
      ready: `Install and restart Prep Vibe (${offer?.version})`,
      installing: "Saving and installing…",
      restarting: "Restarting Prep Vibe…",
      available: retryCheck ? "Check for updates again" : "Retry update download",
    }[stage],
  );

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

    if (!app || host.isClosing() || stage === "restarting") return;

    if (stage === "downloading") {
      if (source === "menu") host.revealInRail();

      return;
    }

    if (source === "menu") manualCheck = true;

    if (checking) return;

    checking = true;
    const result = await app.check();
    const report = manualCheck;
    checking = false;
    manualCheck = false;

    if (Result.isFailure(result)) {
      if (report) {
        showCheckStatus({
          message: "Couldn’t check for updates. Check your connection and try again.",
          action: "check",
        });
      }

      return;
    }

    await applyCheckResult(result.value, report);
  }

  async function applyCheckResult(result: UpdateCheck, report: boolean) {
    switch (result.kind) {
      case "available":
        showOffer(result.offer);
        checkFeedback = undefined;

        if (report) host.revealInRail();

        await download();
        break;
      case "current":
        offer = undefined;
        feedback = undefined;
        stage = "available";

        if (report) {
          showCheckStatus({ message: `Prep Vibe ${result.version} is up to date.` });
        }

        break;
      case "disabled":
        break;
    }
  }

  async function download() {
    const app = host.getAppUpdate();

    if (!app || !offer) return;

    if (!canActivate || stage !== "available") return;

    feedback = undefined;
    progress = undefined;
    stage = "downloading";

    const downloaded = await app.download(offer.id, (percent) => {
      progress = percent;
    });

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

    if (!canActivate || stage !== "ready") return;

    if (!app || !offer) return;

    if (!host.beginInstallation()) {
      feedback = { message: "Finish the current editor action, then try installing again." };

      return;
    }

    const { id } = offer;
    stage = "installing";
    feedback = undefined;

    try {
      const installed = await Result.pipe(
        host.flushForInstallation(),
        Result.andThen(() => app.install(id)),
      );

      if (Result.isSuccess(installed)) {
        stage = "restarting";
      } else {
        if (installed.error.kind !== "draft-blocked") handleInstallError(installed.error);
        host.closeOverlay();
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

  function activate() {
    if (stage === "ready") {
      void install();
    } else if (stage === "available") {
      if (retryCheck) void check("menu");
      else void download();
    }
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
    get progress() {
      return progress;
    },
    get label() {
      return label;
    },
    get canActivate() {
      return canActivate;
    },
    get checkFeedback() {
      return checkFeedback;
    },
    check,
    activate,
    dismissCheckStatus() {
      checkFeedback = undefined;
    },
  };
}
