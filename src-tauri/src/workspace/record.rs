use std::{fs, path::Path};

use serde::Serialize;

use super::WorkspaceError;

pub(super) fn persist(
    path: &Path,
    record: &impl Serialize,
    replace: bool,
) -> Result<(), WorkspaceError> {
    let failed = WorkspaceError::recovery_needed;
    let directory = path.parent().ok_or_else(failed)?;
    fs::create_dir_all(directory).map_err(|_| failed())?;
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| failed())?;
    serde_json::to_writer(&mut file, record).map_err(|_| failed())?;
    file.as_file().sync_all().map_err(|_| failed())?;
    if replace {
        file.persist(path).map_err(|_| failed())?;
    } else {
        file.persist_noclobber(path).map_err(|_| failed())?;
    }
    sync_publication(path)
}

pub(super) fn sync_publication(path: &Path) -> Result<(), WorkspaceError> {
    let failed = WorkspaceError::recovery_needed;
    let directory = path.parent().ok_or_else(failed)?;
    let parent = directory.parent().ok_or_else(failed)?;
    for path in [directory, parent] {
        fs::File::open(path)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| failed())?;
    }
    Ok(())
}
