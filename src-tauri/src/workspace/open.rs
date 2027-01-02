use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
};

use cap_std::{ambient_authority, fs::Dir};

use super::{
    ActiveWorkspace, Campaign, NoteEntry, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    catalog_entry, create, deletion, digest, pdfs, record, recovery, rename, visit_notes,
};

const RECENT_LIMIT: usize = 10;

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum SavedFolders {
    Last(PathBuf),
    Recent(Vec<PathBuf>),
}

fn saved_folders(store: &WorkspaceStore) -> Result<Option<Vec<PathBuf>>, WorkspaceError> {
    let bytes = match fs::read(&store.last_file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Some(Vec::new())),
        Err(_) => return Err(WorkspaceError::recovery_needed()),
    };
    let mut paths = match serde_json::from_slice(&bytes) {
        Ok(SavedFolders::Last(path)) if path.is_absolute() => {
            vec![fs::canonicalize(&path).unwrap_or(path)]
        }
        Ok(SavedFolders::Recent(paths)) => paths,
        _ => return Ok(None),
    };
    paths.truncate(RECENT_LIMIT);
    Ok(Some(paths))
}

fn campaign_key(path: &Path) -> String {
    digest(path.as_os_str().as_encoded_bytes())
}

pub fn recent_folders(store: &WorkspaceStore) -> Result<Vec<(String, PathBuf)>, WorkspaceError> {
    Ok(saved_folders(store)?
        .unwrap_or_default()
        .into_iter()
        .map(|path| (campaign_key(&path), path))
        .collect())
}

pub fn restore_campaign(store: &WorkspaceStore) -> Result<Option<Campaign>, WorkspaceError> {
    let mut active = store.active()?;
    let folders = saved_folders(store)?.ok_or_else(WorkspaceError::recovery_needed)?;
    let Some(root) = folders.first() else {
        return Ok(None);
    };
    let prepared = load_campaign(store, root, active.as_ref())?;
    Ok(Some(activate_campaign(store, &mut active, prepared)))
}

pub fn open_recent(store: &WorkspaceStore, key: &str) -> Result<Campaign, WorkspaceError> {
    let root = recent_folders(store)?
        .into_iter()
        .find_map(|(id, root)| (id == key).then_some(root))
        .ok_or_else(WorkspaceError::folder_unavailable)?;
    open_campaign(store, root)
}

pub fn open_campaign(store: &WorkspaceStore, root: PathBuf) -> Result<Campaign, WorkspaceError> {
    let mut active = store.active()?;
    let prepared = load_campaign(store, &root, active.as_ref())?;
    let canonical = &prepared.0.root_path;
    let mut folders = saved_folders(store)?.unwrap_or_default();
    folders.retain(|path| path != canonical);
    folders.insert(0, canonical.clone());
    folders.truncate(RECENT_LIMIT);
    record::persist(&store.last_file, &folders, true)?;
    Ok(activate_campaign(store, &mut active, prepared))
}

fn activate_campaign(
    store: &WorkspaceStore,
    current: &mut Option<ActiveWorkspace>,
    (workspace, mut campaign, mut recovery): (ActiveWorkspace, Campaign, deletion::RecoveryReport),
) -> Campaign {
    let active = current.insert(workspace);
    let released = recovery.recover_after_open(store, active);
    if !released.is_empty() {
        let replay_failed = create::resume_on_open(store, active, true).is_err();
        if replay_failed {
            active.pending_image_mutations.extend(released);
        }
        let refreshed = read_campaign_catalog(store, active);
        if replay_failed || refreshed.is_err() {
            recovery.warning = Some(
                "Prep Vibe couldn’t finish reopening the campaign’s notes. Reopen the campaign to try again.",
            );
        }
        if let Ok(updated) = refreshed {
            campaign = updated;
        }
    }
    campaign.deletion_recovery = recovery.paths;
    campaign.deletion_recovery_warning = recovery.warning;
    campaign
}

fn load_campaign(
    store: &WorkspaceStore,
    root: &Path,
    current: Option<&ActiveWorkspace>,
) -> Result<(ActiveWorkspace, Campaign, deletion::RecoveryReport), WorkspaceError> {
    if !root.is_absolute() {
        return Err(WorkspaceError::folder_unavailable());
    }

    let canonical = fs::canonicalize(root).map_err(|_| WorkspaceError::folder_unavailable())?;
    let recovery_key = campaign_key(&canonical);
    let root = Dir::open_ambient_dir(&canonical, ambient_authority())
        .map_err(|_| WorkspaceError::folder_unavailable())?;
    let mut active = ActiveWorkspace {
        handle: WorkspaceHandle::new(),
        create_directories: create::create_directories(&root),
        root,
        root_path: canonical,
        recovery_key,
        sources: HashMap::new(),
        deletion_session: None,
        pending_image_mutations: HashMap::new(),
        deletion_journal_unavailable: false,
    };
    let closing = current
        .filter(|workspace| workspace.recovery_key == active.recovery_key)
        .map(|workspace| &workspace.handle);
    let deletion = deletion::recover_on_open(store, &mut active, closing);
    create::resume_on_open(store, &active, deletion.can_replay_pending_creates)?;
    rename::resume_on_open(store, &mut active)?;
    let campaign = read_campaign_catalog(store, &mut active)?;
    Ok((active, campaign, deletion))
}

fn read_campaign_catalog(
    store: &WorkspaceStore,
    active: &mut ActiveWorkspace,
) -> Result<Campaign, WorkspaceError> {
    active.create_directories = create::create_directories(&active.root);

    let mut notes = Vec::new();
    scan_notes(&active.root, Path::new("."), &mut notes)
        .map_err(|_| WorkspaceError::folder_unavailable())?;
    recovery::include_unavailable_create_drafts(store, active, &mut notes)?;
    notes.sort_by(|left, right| left.path.0.cmp(&right.path.0));

    Ok(Campaign {
        workspace: active.handle.clone(),
        key: active.recovery_key.clone(),
        notes,
        pdfs: pdfs::catalog(&active.root).map_err(|_| WorkspaceError::folder_unavailable())?,
        create_directories: active.create_directories.clone(),
        deletion_recovery: Vec::new(),
        deletion_recovery_warning: None,
    })
}

fn scan_notes(root: &Dir, directory: &Path, notes: &mut Vec<NoteEntry>) -> io::Result<()> {
    visit_notes(root, directory, false, &mut |path| {
        notes.extend(catalog_entry(root, path));
        Ok(())
    })
}
