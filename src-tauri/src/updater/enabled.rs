use std::time::Duration;

use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State, async_runtime};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use uuid::Uuid;

const CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const PLATFORM: &str = "darwin-aarch64";
const RELEASES: &str = "https://github.com/JohannesKlauss/prep-vibe/releases";

#[derive(Clone, Serialize)]
pub struct UpdateOffer {
    id: Uuid,
    version: String,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum UpdateCheck {
    Current { version: String },
    Available { offer: UpdateOffer },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum UpdateError {
    CheckFailed,
    DownloadFailed,
    VerificationFailed,
    InstallFailed,
    Busy,
    StaleOffer,
    PreviousAppRetained { path: String },
}

struct Candidate {
    offer: UpdateOffer,
    update: Update,
    bytes: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct UpdateSession(async_runtime::Mutex<Option<Candidate>>);

#[derive(Deserialize)]
struct Manifest<'a> {
    version: &'a str,
    #[serde(borrow)]
    platforms: Platforms<'a>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Platforms<'a> {
    #[serde(rename = "darwin-aarch64", borrow)]
    arm64: Asset<'a>,
}

#[derive(Deserialize)]
struct Asset<'a> {
    url: &'a str,
    signature: &'a str,
}

fn canonical_version(manifest: &Value) -> Result<Version, UpdateError> {
    let manifest = Manifest::deserialize(manifest).map_err(|_| UpdateError::CheckFailed)?;
    let version = Version::parse(manifest.version).map_err(|_| UpdateError::CheckFailed)?;
    if !version.pre.is_empty() || !version.build.is_empty() {
        return Err(UpdateError::CheckFailed);
    }
    let expected_url =
        format!("{RELEASES}/download/v{version}/Prep-Vibe-v{version}-arm64.app.tar.gz");
    let asset = manifest.platforms.arm64;
    if asset.url != expected_url || asset.signature.trim().is_empty() {
        return Err(UpdateError::CheckFailed);
    }
    Ok(version)
}

async fn fetch_update<R: Runtime>(
    app: &AppHandle<R>,
    timeout: Duration,
) -> Result<Option<Update>, UpdateError> {
    // Validate the static feed before comparing versions. The plugin's default
    // comparator skips platform validation for an equal or older release.
    let update = app
        .updater_builder()
        .target(PLATFORM)
        .timeout(timeout)
        .version_comparator(|_, _| true)
        .build()
        .map_err(|_| UpdateError::CheckFailed)?
        .check()
        .await
        .map_err(|_| UpdateError::CheckFailed)?
        .ok_or(UpdateError::CheckFailed)?;
    let version = canonical_version(&update.raw_json)?;
    Ok((version > app.package_info().version).then_some(update))
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> Result<UpdateCheck, UpdateError> {
    let session = app.state::<UpdateSession>();
    let mut candidate = session.0.try_lock().map_err(|_| UpdateError::Busy)?;
    let current = &app.package_info().version;
    let Some(mut update) = fetch_update(&app, CHECK_TIMEOUT).await? else {
        *candidate = None;
        return Ok(UpdateCheck::Current {
            version: current.to_string(),
        });
    };

    let offered = (&update.version, &update.signature);
    if let Some(previous) = candidate
        .as_ref()
        .filter(|previous| (&previous.update.version, &previous.update.signature) == offered)
    {
        return Ok(UpdateCheck::Available {
            offer: previous.offer.clone(),
        });
    }

    update.timeout = Some(DOWNLOAD_TIMEOUT);
    let offer = UpdateOffer {
        id: Uuid::new_v4(),
        version: update.version.clone(),
    };
    *candidate = Some(Candidate {
        offer: offer.clone(),
        update,
        bytes: None,
    });
    Ok(UpdateCheck::Available { offer })
}

fn find_candidate(
    candidate: &mut Option<Candidate>,
    offer_id: Uuid,
) -> Result<&mut Candidate, UpdateError> {
    candidate
        .as_mut()
        .filter(|candidate| candidate.offer.id == offer_id)
        .ok_or(UpdateError::StaleOffer)
}

#[tauri::command]
pub async fn download_update(
    session: State<'_, UpdateSession>,
    offer_id: Uuid,
    progress: Channel<u8>,
) -> Result<(), UpdateError> {
    let mut state = session.0.try_lock().map_err(|_| UpdateError::Busy)?;
    let candidate = find_candidate(&mut state, offer_id)?;
    if candidate.bytes.is_none() {
        let mut received = 0u128;
        let mut last_percent = None;
        candidate.bytes = Some(
            candidate
                .update
                .download(
                    |chunk, total| {
                        received += chunk as u128;
                        if let Some(total) = total.filter(|total| *total > 0) {
                            let percent = (received * 100 / u128::from(total)).min(100) as u8;
                            if last_percent != Some(percent) {
                                last_percent = Some(percent);
                                let _ = progress.send(percent);
                            }
                        }
                    },
                    || {},
                )
                .await
                .map_err(download_error)?,
        );
    }
    Ok(())
}

fn download_error(error: Error) -> UpdateError {
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => UpdateError::VerificationFailed,
        _ => UpdateError::DownloadFailed,
    }
}

fn install_error(error: Error) -> UpdateError {
    match error {
        Error::PreviousAppNotRestored(path) => UpdateError::PreviousAppRetained {
            path: path.to_string_lossy().into_owned(),
        },
        _ => UpdateError::InstallFailed,
    }
}

#[tauri::command]
pub async fn install_update(app: AppHandle, offer_id: Uuid) -> Result<(), UpdateError> {
    let session = app.state::<UpdateSession>();
    let mut state = session.0.try_lock().map_err(|_| UpdateError::Busy)?;
    let candidate = find_candidate(&mut state, offer_id)?;
    let Some(bytes) = candidate.bytes.take() else {
        return Err(UpdateError::StaleOffer);
    };
    let update = candidate.update.clone();
    let (result, bytes) = async_runtime::spawn_blocking(move || (update.install(&bytes), bytes))
        .await
        .map_err(|_| UpdateError::InstallFailed)?;
    if let Err(error) = result {
        candidate.bytes = Some(bytes);
        return Err(install_error(error));
    }

    *state = None;
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests;
