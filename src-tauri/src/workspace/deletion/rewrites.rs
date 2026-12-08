use std::{
    collections::HashSet,
    io,
    path::{Path, PathBuf},
};

use cap_std::fs::{Dir, OpenOptions, OpenOptionsExt};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CommittedRewrite, DeleteFailure, DeleteJournal, DeleteRestoreError, Intent,
    MutationCheckpoint, NotePath, NoteRewrite, Revision, WorkspaceError, WorkspaceStore, recovery,
    stale,
    trash::{self, FileIdentity},
};
use crate::workspace::{
    draft::{Source, note_directory, rewrite_source, sync_directory, write_replacement},
    open_markdown,
};

#[derive(Deserialize, Serialize)]
pub(super) struct Rewrite {
    request: NoteRewrite,
    original: FileIdentity,
    committed: CommittedRewrite,
    staged: Option<FileIdentity>,
    temporary: Uuid,
    #[serde(default)]
    bom: bool,
    #[serde(default = "previous_exchange_policy")]
    exchange_allowed: bool,
}

// Older intents populated and published a stage in one step.
fn previous_exchange_policy() -> bool {
    true
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RewriteFile {
    Missing,
    Original,
    Replacement,
    Reservation,
    Unknown,
}

struct RewritePaths {
    directory: Dir,
    note: PathBuf,
    temporary: PathBuf,
}

#[derive(Clone, Copy)]
enum Exchange {
    Publish,
    RollBack,
}

impl Rewrite {
    fn new(
        store: &WorkspaceStore,
        active: &mut ActiveWorkspace,
        request: NoteRewrite,
    ) -> Result<Self, DeleteRestoreError> {
        let path = &request.base.path;
        let origin = trash::origin(active, path, &request.base.revision)
            .ok_or_else(|| stale(vec![path.clone()]))?;
        if recovery::review_recovery(store, active, path, Some(&origin.bytes))?.is_some() {
            return Err(DeleteRestoreError::Operation(
                DeleteFailure::RewriteFailed {
                    paths: vec![path.clone()],
                    message: "Open the note and review its recovered edits before changing its links.",
                },
            ));
        }
        let source = active.current_source(path, &request.base.revision, &origin.bytes)?;
        let (after, inverse) = rewrite_source(source, &request.changes)?;
        let revision = Revision::of(&after.to_bytes());
        let bom = after.bom;
        let snapshot = after.into_snapshot(path.clone(), revision);
        Ok(Self {
            request,
            original: origin.identity,
            committed: CommittedRewrite { snapshot, inverse },
            staged: None,
            temporary: Uuid::new_v4(),
            bom,
            exchange_allowed: false,
        })
    }

    pub(super) fn path(&self) -> &NotePath {
        &self.request.base.path
    }

    pub(super) fn request(&self) -> &NoteRewrite {
        &self.request
    }

    pub(super) fn committed(&self) -> &CommittedRewrite {
        &self.committed
    }

    fn location(&self, active: &ActiveWorkspace) -> Result<RewritePaths, WorkspaceError> {
        let (directory, note) = note_directory(&active.root, self.path())?;
        let temporary = format!(".prep-vibe-{}.tmp", self.temporary).into();
        Ok(RewritePaths {
            directory,
            note,
            temporary,
        })
    }

    fn reserve(&mut self, active: &ActiveWorkspace) -> Result<(), DeleteRestoreError> {
        let RewritePaths {
            directory,
            temporary: temp,
            ..
        } = self.location(active)?;
        let failed = || write_error(&self.request.base.path);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true).mode(0o600);
        let stage = directory.open_with(&temp, &options).map_err(|_| failed())?;
        self.staged = FileIdentity::of(&stage.into_std().metadata().map_err(|_| failed())?);
        sync_directory(&directory).map_err(|_| failed())
    }

    fn classify(&self, directory: &Dir, path: &Path) -> RewriteFile {
        match directory.symlink_metadata(path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return RewriteFile::Missing,
            Ok(metadata) if metadata.is_file() => (),
            _ => return RewriteFile::Unknown,
        }
        let Some((identity, bytes)) = read_file(directory, path) else {
            return RewriteFile::Unknown;
        };
        self.classify_bytes(identity, &bytes)
    }

    fn classify_bytes(&self, identity: FileIdentity, bytes: &[u8]) -> RewriteFile {
        let revision = Revision::of(bytes);
        if identity == self.original && revision == self.request.base.revision {
            return RewriteFile::Original;
        }
        // The UUID is durable before reserving any file, but its identity is recorded later.
        match (self.staged, bytes.is_empty()) {
            (None, true) => RewriteFile::Reservation,
            (Some(staged), _) if identity == staged => self.classify_stage(&revision),
            _ => RewriteFile::Unknown,
        }
    }

    fn classify_stage(&self, revision: &Revision) -> RewriteFile {
        if *revision == self.committed.snapshot.revision {
            RewriteFile::Replacement
        } else if self.exchange_allowed {
            RewriteFile::Unknown
        } else {
            RewriteFile::Reservation
        }
    }

    fn stage(&self, active: &ActiveWorkspace) -> Result<(), DeleteRestoreError> {
        let RewritePaths {
            directory,
            note: name,
            temporary: temp,
        } = self.location(active)?;
        let failed = || write_error(self.path());
        if self.classify(&directory, &name) != RewriteFile::Original {
            return Err(stale(vec![self.path().clone()]));
        }
        let permissions = directory
            .symlink_metadata(&name)
            .map_err(|_| failed())?
            .permissions();
        let mut options = OpenOptions::new();
        options.write(true);
        let staged = directory.open_with(&temp, &options).map_err(|_| failed())?;
        let file = staged.into_std();
        if FileIdentity::of(&file.metadata().map_err(|_| failed())?) != self.staged {
            return Err(failed());
        }
        let snapshot = &self.committed.snapshot;
        let source = Source {
            markdown_lf: snapshot.markdown_lf.clone(),
            line_endings: snapshot.line_endings.clone(),
            bom: self.bom,
        };
        write_replacement(
            &cap_std::fs::File::from_std(file),
            &source.to_bytes(),
            Some(permissions),
        )
        .map_err(|_| failed())
    }

    fn publish(
        &self,
        active: &ActiveWorkspace,
        before_exchange: impl FnOnce() -> Result<(), WorkspaceError>,
    ) -> Result<(), DeleteRestoreError> {
        let paths = self.location(active)?;
        if self.classify(&paths.directory, &paths.temporary) != RewriteFile::Replacement {
            return Err(write_error(self.path()));
        }
        let conflict = || stale(vec![self.path().clone()]);
        if self.classify(&paths.directory, &paths.note) != RewriteFile::Original {
            return Err(conflict());
        }

        before_exchange()?;
        if self.swap(&paths, Exchange::Publish)? {
            Ok(())
        } else {
            Err(conflict())
        }
    }

    fn swap(&self, paths: &RewritePaths, effect: Exchange) -> Result<bool, DeleteRestoreError> {
        let RewritePaths {
            directory,
            note,
            temporary,
        } = paths;
        let (expected, incoming) = match effect {
            Exchange::Publish => (RewriteFile::Original, RewriteFile::Replacement),
            Exchange::RollBack => (RewriteFile::Replacement, RewriteFile::Original),
        };
        let uncertain = || incomplete(vec![self.path().clone()]);
        exchange(directory, temporary, note).map_err(|_| write_error(self.path()))?;
        sync_directory(directory).map_err(|_| uncertain())?;

        // Keep the displaced file, then reverse the exchange if a concurrent write won.
        if self.classify(directory, temporary) == expected {
            return Ok(true);
        }
        if self.classify(directory, note) == incoming {
            exchange(directory, temporary, note).map_err(|_| uncertain())?;
            sync_directory(directory).map_err(|_| uncertain())?;
            if self.classify(directory, temporary) == incoming {
                return Ok(false);
            }
        }
        Err(uncertain())
    }

    fn revert(&self, active: &ActiveWorkspace) -> Result<(), WorkspaceError> {
        let paths = self.location(active)?;
        match self.classify(&paths.directory, &paths.temporary) {
            RewriteFile::Missing => return self.verify_rollback(&paths),
            RewriteFile::Reservation | RewriteFile::Replacement => (),
            RewriteFile::Original => self.undo_exchange(&paths)?,
            RewriteFile::Unknown => return Err(WorkspaceError::recovery_needed()),
        }
        sync_directory(&paths.directory)
    }

    fn verify_rollback(&self, paths: &RewritePaths) -> Result<(), WorkspaceError> {
        if self.may_have_exchanged()
            && self.classify(&paths.directory, &paths.note) != RewriteFile::Original
        {
            return Err(WorkspaceError::recovery_needed());
        }
        sync_directory(&paths.directory)
    }

    fn undo_exchange(&self, paths: &RewritePaths) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        if !self.may_have_exchanged()
            || self.classify(&paths.directory, &paths.note) != RewriteFile::Replacement
        {
            return Err(failed());
        }
        if self.swap(paths, Exchange::RollBack).map_err(|_| failed())? {
            Ok(())
        } else {
            Err(failed())
        }
    }

    fn may_have_exchanged(&self) -> bool {
        self.exchange_allowed && self.staged.is_some()
    }

    fn cleanup(
        &self,
        active: &ActiveWorkspace,
        owned: &[RewriteFile],
    ) -> Result<(), WorkspaceError> {
        let RewritePaths {
            directory,
            temporary,
            ..
        } = self.location(active)?;
        let file = self.classify(&directory, &temporary);

        if file == RewriteFile::Missing {
            return sync_directory(&directory);
        }
        if owned.contains(&file) {
            return discard_file(&directory, &temporary);
        }
        Err(WorkspaceError::recovery_needed())
    }

    fn is_published(&self, active: &ActiveWorkspace) -> bool {
        trash::origin(active, self.path(), &self.committed.snapshot.revision)
            .is_some_and(|origin| Some(origin.identity) == self.staged)
    }
}

fn read_file(directory: &Dir, path: &Path) -> Option<(FileIdentity, Vec<u8>)> {
    let (file, bytes) = open_markdown(directory, path).ok()?;
    let file = file.into_std();
    let identity = FileIdentity::of(&file.metadata().ok()?)?;
    Some((identity, bytes))
}

pub(super) fn prepare(
    store: &WorkspaceStore,
    active: &mut ActiveWorkspace,
    requests: Vec<NoteRewrite>,
) -> Result<Vec<Rewrite>, DeleteRestoreError> {
    requests
        .into_iter()
        .map(|request| Rewrite::new(store, active, request))
        .collect()
}

fn discard_file(directory: &Dir, path: &Path) -> Result<(), WorkspaceError> {
    directory
        .remove_file(path)
        .map_err(|_| WorkspaceError::recovery_needed())?;
    sync_directory(directory)
}

#[cfg(target_os = "macos")]
fn exchange(directory: &Dir, left: &Path, right: &Path) -> io::Result<()> {
    use rustix::fs::{RenameFlags, renameat_with};
    const NOFOLLOW_ANY: RenameFlags = RenameFlags::from_bits_retain(0x10);
    renameat_with(
        directory,
        left,
        directory,
        right,
        RenameFlags::EXCHANGE | NOFOLLOW_ANY,
    )
    .map_err(io::Error::from)
}

#[cfg(not(target_os = "macos"))]
fn exchange(_directory: &Dir, _left: &Path, _right: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

pub(super) fn valid_requests(requests: &[NoteRewrite]) -> bool {
    let mut seen = HashSet::new();
    requests.iter().all(|request| {
        request.base.is_valid() && seen.insert(&request.base.path) && !request.changes.is_empty()
    })
}

pub(super) fn apply(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
    (checkpoint, map_error): (
        &mut impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
        impl FnOnce(DeleteRestoreError) -> DeleteRestoreError,
    ),
) -> Result<(), DeleteRestoreError> {
    record.create(intent)?;
    record.sync_publication()?;
    if intent.operation_rewrites().is_empty() {
        return Ok(());
    }

    stage(active, record, intent, checkpoint)
        .and_then(|()| publish(active, intent, checkpoint))
        .map_err(|error| abort(active, record, intent, map_error(error)))
}

fn stage(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
    checkpoint: &mut impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<(), DeleteRestoreError> {
    for rewrite in intent.operation_rewrites_mut() {
        rewrite.reserve(active)?;
    }
    record.persist(intent)?;
    for rewrite in intent.operation_rewrites_mut() {
        rewrite.stage(active)?;
    }
    if checkpoint(MutationCheckpoint::StageWritten).is_err() {
        return Err(intent.unresolved());
    }
    for rewrite in intent.operation_rewrites_mut() {
        rewrite.exchange_allowed = true;
    }
    Ok(record.persist(intent)?)
}

fn publish(
    active: &ActiveWorkspace,
    intent: &Intent,
    checkpoint: &mut impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<(), DeleteRestoreError> {
    for rewrite in intent.operation_rewrites() {
        checkpoint(MutationCheckpoint::BeforeSource)?;
        rewrite.publish(active, || {
            checkpoint(MutationCheckpoint::BeforeSourceExchange)
        })?;
        checkpoint(MutationCheckpoint::AfterSource).map_err(|_| intent.unresolved())?;
    }
    Ok(())
}

pub(super) fn abort(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
    error: DeleteRestoreError,
) -> DeleteRestoreError {
    if matches!(
        error,
        DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { .. })
    ) {
        return error;
    }
    if let Err(failure) = rollback(active, record, intent) {
        return failure;
    }
    let retired = if intent.restore.is_some() {
        record.abandon_restore()
    } else {
        record.retire()
    };
    if retired.is_ok() {
        return error;
    }
    let cause = match &error {
        DeleteRestoreError::Operation(
            DeleteFailure::RestoreBlocked { message, .. }
            | DeleteFailure::TrashUnavailable { message, .. }
            | DeleteFailure::RewriteFailed { message, .. }
            | DeleteFailure::StalePreview { message, .. },
        ) => message,
        _ => "Prep Vibe couldn’t finish the note changes.",
    };
    DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete {
        paths: intent.unresolved_paths(),
        message: format!("{cause} Prep Vibe couldn’t clear the note mutation journal.").into(),
    })
}

pub(super) fn rollback(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
) -> Result<(), DeleteRestoreError> {
    if intent.operation_rewrites().is_empty() {
        return Ok(());
    }

    if !intent.sources_rolled_back {
        affected(intent.operation_rewrites().iter().rev(), |rewrite| {
            rewrite.revert(active)
        })
        .map_err(incomplete)?;
        // Keep all stages until a durable record proves the batch was reversed.
        intent.sources_rolled_back = true;
        record.persist(intent).map_err(|_| intent.unresolved())?;
    } else {
        record.sync_publication().map_err(|_| intent.unresolved())?;
    }

    cleanup(
        active,
        intent.operation_rewrites(),
        &[RewriteFile::Replacement, RewriteFile::Reservation],
    )
}

pub(super) fn verify(
    active: &ActiveWorkspace,
    rewrites: &[Rewrite],
) -> Result<(), DeleteRestoreError> {
    let paths = rewrites
        .iter()
        .filter(|rewrite| !rewrite.is_published(active))
        .map(|rewrite| rewrite.path().clone())
        .collect::<Vec<_>>();
    if paths.is_empty() {
        Ok(())
    } else {
        Err(stale(paths))
    }
}

pub(super) fn finish(
    active: &ActiveWorkspace,
    rewrites: &[Rewrite],
) -> Result<(), DeleteRestoreError> {
    cleanup(active, rewrites, &[RewriteFile::Original])
}

fn cleanup(
    active: &ActiveWorkspace,
    rewrites: &[Rewrite],
    owned: &[RewriteFile],
) -> Result<(), DeleteRestoreError> {
    affected(rewrites.iter(), |rewrite| rewrite.cleanup(active, owned)).map_err(incomplete)
}

fn affected<'a>(
    rewrites: impl Iterator<Item = &'a Rewrite>,
    apply: impl Fn(&Rewrite) -> Result<(), WorkspaceError>,
) -> Result<(), Vec<NotePath>> {
    let paths = rewrites
        .filter(|rewrite| apply(rewrite).is_err())
        .map(|rewrite| rewrite.path().clone())
        .collect::<Vec<_>>();
    if paths.is_empty() { Ok(()) } else { Err(paths) }
}

pub(super) fn unverified_commit(error: DeleteRestoreError) -> DeleteRestoreError {
    match error {
        DeleteRestoreError::Operation(DeleteFailure::StalePreview { paths, .. }) => {
            incomplete(paths)
        }
        other => other,
    }
}

pub(super) fn incomplete(paths: Vec<NotePath>) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete {
        paths,
        message: "Prep Vibe couldn’t verify the note changes. Check the listed files before trying again.".into(),
    })
}

fn write_error(path: &NotePath) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::RewriteFailed {
        paths: vec![path.clone()],
        message: "Prep Vibe couldn’t save the link changes.",
    })
}
