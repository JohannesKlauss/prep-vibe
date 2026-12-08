use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    path::PathBuf,
    thread,
};

use serde_json::json;
use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};

use super::*;

fn fixture_manifest(version: &str) -> Value {
    json!({
        "version": version,
        "platforms": {
            PLATFORM: {
                "url": format!("https://github.com/JohannesKlauss/prep-vibe/releases/download/v{version}/Prep-Vibe-v{version}-arm64.app.tar.gz"),
                "signature": "test-signature",
            }
        }
    })
}

fn test_app(updater_config: Value) -> tauri::App<MockRuntime> {
    let mut context = mock_context(noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), updater_config);
    mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap()
}

fn with_feed(
    status: &str,
    body: &str,
    delay: Duration,
    timeout: Duration,
) -> Result<Option<Update>, UpdateError> {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let (endpoint, server) = serve_once(response, delay);
    let app = test_app(
        json!({ "pubkey": "unused", "endpoints": [endpoint], "dangerousInsecureTransportProtocol": true }),
    );
    let result = async_runtime::block_on(fetch_update(app.handle(), timeout));
    server.join().unwrap();
    result
}

fn serve_once(response: String, delay: Duration) -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/fixture", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(&stream);
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or_default() == 0 || line == "\r\n" {
                break;
            }
        }
        thread::sleep(delay);
        let _ = stream.write_all(response.as_bytes());
    });
    (endpoint, server)
}

#[test]
fn static_feed_distinguishes_newer_equal_and_older_versions() {
    for (version, available) in [("0.1.1", true), ("0.1.0", false), ("0.0.99", false)] {
        let manifest = fixture_manifest(version);
        let result = with_feed(
            "200 OK",
            &manifest.to_string(),
            Duration::ZERO,
            Duration::from_secs(2),
        )
        .unwrap();
        assert_eq!(
            result.map(|update| update.version),
            available.then(|| String::from(version))
        );
    }
}

#[test]
fn static_feed_reports_network_and_manifest_failures() {
    let wrong_platform = json!({ "version": "0.1.1", "platforms": { "darwin-x86_64": { "url": "https://example.com/archive", "signature": "test" } } });
    for (status, body) in [
        ("404 Not Found", "{}"),
        ("200 OK", "broken JSON"),
        ("200 OK", &wrong_platform.to_string()),
    ] {
        assert!(matches!(
            with_feed(status, body, Duration::ZERO, Duration::from_secs(2)),
            Err(UpdateError::CheckFailed)
        ));
    }
    let manifest = fixture_manifest("0.1.1");
    assert!(matches!(
        with_feed(
            "200 OK",
            &manifest.to_string(),
            Duration::from_millis(100),
            Duration::from_millis(50)
        ),
        Err(UpdateError::CheckFailed)
    ));
}

#[test]
fn refuses_to_offer_an_update_with_an_inconsistent_release_manifest() {
    let mut wrong_host = fixture_manifest("0.1.1");
    wrong_host["platforms"][PLATFORM]["url"] =
        json!("https://example.com/Prep-Vibe-v0.1.1-arm64.app.tar.gz");
    let mut wrong_version = fixture_manifest("0.1.1");
    wrong_version["version"] = json!("0.1.2");
    let mut unsigned = fixture_manifest("0.1.1");
    unsigned["platforms"][PLATFORM]["signature"] = json!(" ");

    for (problem, manifest) in [
        ("pre-release", fixture_manifest("0.1.1-rc.1")),
        ("unrecognized host", wrong_host),
        ("archive for a different version", wrong_version),
        ("missing signature", unsigned),
    ] {
        assert!(
            matches!(
                with_feed(
                    "200 OK",
                    &manifest.to_string(),
                    Duration::ZERO,
                    Duration::from_secs(2),
                ),
                Err(UpdateError::CheckFailed)
            ),
            "accepted a release with {problem}"
        );
    }
}

#[test]
#[ignore = "requires staged release assets and their config"]
fn verify_staged_update() {
    let config: Value =
        serde_json::from_slice(&fs::read(env::var_os("UPDATE_TEST_CONFIG").unwrap()).unwrap())
            .unwrap();
    let assets = PathBuf::from(env::var_os("UPDATE_TEST_ASSETS").unwrap());
    let manifest: Value =
        serde_json::from_slice(&fs::read(assets.join("latest.json")).unwrap()).unwrap();
    let version = canonical_version(&manifest).unwrap();
    let bytes = fs::read(assets.join(format!("Prep-Vibe-v{version}-arm64.app.tar.gz"))).unwrap();
    let app = test_app(config["plugins"]["updater"].clone());
    let install_dir = tempfile::tempdir().unwrap();
    let installed = install_dir.path().join("Prep Vibe.app");
    let executable = installed.join("Contents/MacOS/prep-vibe");
    fs::create_dir_all(executable.parent().unwrap()).unwrap();
    fs::write(&executable, "old fixture app").unwrap();
    let updater = app
        .updater_builder()
        .target(PLATFORM)
        .executable_path(&executable)
        .version_comparator(|_, _| true)
        .build()
        .unwrap();
    let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
    update.verify(&bytes).unwrap();
    verify_interrupted_download(update.clone());

    let mut altered = bytes;
    altered.push(b'!');
    assert_eq!(
        download_error(update.verify(&altered).unwrap_err()),
        UpdateError::VerificationFailed
    );
    altered.pop();
    update.install(&altered).unwrap();
    assert_ne!(fs::read(executable).unwrap(), b"old fixture app");
    assert!(installed.join("Contents/Info.plist").is_file());

    if let Some(app_path) = env::var_os("UPDATE_TEST_READ_ONLY_APP") {
        verify_denied_replacement(&app, PathBuf::from(app_path), &manifest, &altered);
    }

    let other_version = Version::new(version.major, version.minor, version.patch ^ 1);
    let mut wrong_version = fixture_manifest(&other_version.to_string());
    wrong_version["platforms"][PLATFORM]["signature"] =
        manifest["platforms"][PLATFORM]["signature"].clone();
    let update = updater.restore_update(wrong_version).unwrap().unwrap();
    assert_eq!(
        download_error(update.verify(&altered).unwrap_err()),
        UpdateError::VerificationFailed
    );

    if let Some(key_path) = env::var_os("UPDATE_TEST_WRONG_KEY") {
        let key = fs::read_to_string(key_path).unwrap();
        let updater = app
            .updater_builder()
            .target(PLATFORM)
            .pubkey(key)
            .version_comparator(|_, _| true)
            .build()
            .unwrap();
        let update = updater.restore_update(manifest).unwrap().unwrap();
        assert_eq!(
            download_error(update.verify(&altered).unwrap_err()),
            UpdateError::VerificationFailed
        );
    }
}

fn verify_interrupted_download(mut update: Update) {
    // The production download also follows a check, which initializes the TLS provider.
    with_feed(
        "200 OK",
        &update.raw_json.to_string(),
        Duration::ZERO,
        Duration::from_secs(2),
    )
    .unwrap();
    let (endpoint, server) = serve_once(
        String::from("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\nshort"),
        Duration::ZERO,
    );
    update.download_url = endpoint.parse().unwrap();
    update.timeout = Some(Duration::from_secs(2));
    let error = async_runtime::block_on(update.download(|_, _| {}, || {})).unwrap_err();
    server.join().unwrap();
    assert_eq!(download_error(error), UpdateError::DownloadFailed);
}

fn verify_denied_replacement(
    app: &tauri::App<MockRuntime>,
    app_path: PathBuf,
    manifest: &Value,
    package: &[u8],
) {
    let probe = app_path.join(format!(".prep-vibe-test-{}", Uuid::new_v4()));
    let probe_result = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe);
    match probe_result {
        Ok(_) => {
            fs::remove_file(probe).unwrap();
            panic!("Denied replacement fixture must be on a read-only volume");
        }
        Err(error) => assert_eq!(error.kind(), std::io::ErrorKind::ReadOnlyFilesystem),
    }
    let executable = app_path.join("Contents/MacOS/prep-vibe");
    let before = fs::read(&executable).unwrap();
    let updater = app
        .updater_builder()
        .target(PLATFORM)
        .executable_path(&executable)
        .version_comparator(|_, _| true)
        .build()
        .unwrap();
    let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
    assert_eq!(
        install_error(update.install(package).unwrap_err()),
        UpdateError::InstallFailed
    );
    assert_eq!(fs::read(executable).unwrap(), before);
}
