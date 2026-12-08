use super::*;
use crate::workspace::{DraftChanges, draft::EditStep, open_draft, recover_draft};

#[test]
fn backlink_rewrites_wait_for_recovered_drafts() {
    let fixture = Fixture::new();
    let request = backlink_request(&fixture);
    let base = request.rewrites[0].base.clone();
    open_draft(&fixture.store, fixture.workspace.clone(), base.path.clone()).unwrap();
    recover_draft(
        &fixture.store,
        DraftChanges {
            workspace: fixture.workspace.clone(),
            path: base.path,
            base: base.revision,
            steps: vec![EditStep {
                changes: vec![RangeEdit {
                    from_utf16: 0,
                    to_utf16: 0,
                    insert_lf: "Recovered writing. ".into(),
                    line_endings: vec![],
                }],
            }],
        },
    )
    .unwrap();

    assert!(matches!(
        delete_with(&fixture.store, request, |_| panic!("Trash should wait for recovered edits"), |_| Ok(())),
        Err(DeleteRestoreError::Operation(DeleteFailure::RewriteFailed { paths, .. })) if paths == [NotePath(SOURCE.into())]
    ));
    assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), LINK_BYTES);
    fixture.assert_target_intact();
}

#[cfg(target_os = "macos")]
#[test]
fn preserves_an_external_write_at_the_source_exchange_boundary() {
    let fixture = Fixture::new();
    let request = backlink_request(&fixture);
    let source = fixture.root.join(SOURCE);
    let newer = b"A newer edit after the last source check";
    let result = delete_with(
        &fixture.store,
        request,
        |_| panic!("Trash should not run after an external source edit"),
        |checkpoint| {
            if matches!(checkpoint, MutationCheckpoint::BeforeSourceExchange) {
                fs::write(&source, newer).unwrap();
            }
            Ok(())
        },
    );
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(DeleteFailure::StalePreview { paths, .. }))
            if paths == [NotePath(SOURCE.into())]
    ));
    assert_eq!(fs::read(source).unwrap(), newer);
    assert_eq!(fs::read(fixture.root.join(SECOND)).unwrap(), LINK_BYTES);
    fixture.assert_target_intact();
    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert!(reopened.deletion_recovery.is_empty());
}

#[test]
fn rejects_a_rewrite_that_would_turn_literal_text_into_a_bom() {
    let fixture = Fixture::new();
    let source = fixture.root.join(SOURCE);
    let note = "[\u{feff}](Target.md) x";
    fs::write(&source, note).unwrap();
    let mut request = fixture.request(Uuid::new_v4());
    let base = &mut request.observed[1];
    base.revision = Revision::of(note.as_bytes());
    request.rewrites.push(NoteRewrite {
        base: base.clone(),
        changes: vec![RangeEdit {
            from_utf16: 0,
            to_utf16: 14,
            insert_lf: "\u{feff}".into(),
            line_endings: vec![],
        }],
    });

    assert!(matches!(
        delete_with(
            &fixture.store,
            request,
            |_| panic!("Trash should not run after an unrepresentable source change"),
            |_| Ok(()),
        ),
        Err(DeleteRestoreError::Workspace(
            WorkspaceError::InvalidRequest { .. }
        ))
    ));
    assert_eq!(fs::read_to_string(source).unwrap(), note);
    fixture.assert_target_intact();
}

#[test]
fn retry_and_reopen_can_both_finish_a_recorded_trash_move_for_its_live_owner() {
    for reopen in [false, true] {
        let fixture = Fixture::new();
        let request = backlink_request(&fixture);
        let interrupted = delete_with(
            &fixture.store,
            request.clone(),
            |target| fixture.trash(target),
            |checkpoint| match checkpoint {
                MutationCheckpoint::BeforeSourceCleanup => Err(WorkspaceError::recovery_needed()),
                _ => Ok(()),
            },
        );
        assert!(matches!(
            interrupted,
            Err(DeleteRestoreError::Operation(
                DeleteFailure::RecoveryIncomplete { .. }
            ))
        ));

        let newer = b"A with a later save";
        fs::write(fixture.root.join(SOURCE), newer).unwrap();
        let other_window = WorkspaceStore::new(fixture.store.last_file.clone());
        if reopen {
            let opened = restore_campaign(&other_window).unwrap().unwrap();
            assert!(opened.deletion_recovery.is_empty());
        }

        let receipt = delete_with(
            &fixture.store,
            request,
            |_| panic!("The note already moved to Trash"),
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(receipt.rewrites.len(), 2);
        assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), newer);
        assert_eq!(
            receipt.rewrites[0].snapshot.revision,
            Revision::of(LABEL_BYTES)
        );
        assert_eq!(
            fs::read(fixture.directory.path().join("Trash.md")).unwrap(),
            TARGET_BYTES
        );
    }
}

#[test]
fn interrupted_rollback_retries_without_rejecting_an_untouched_source() {
    let fixture = Fixture::new();
    let request = backlink_request(&fixture);
    let interrupted = delete_with(
        &fixture.store,
        request.clone(),
        |_| panic!("Trash should not run"),
        |step| match step {
            MutationCheckpoint::AfterSource => Err(WorkspaceError::recovery_needed()),
            _ => Ok(()),
        },
    );
    assert!(interrupted.is_err());
    fs::write(fixture.root.join(SOURCE), b"A with newer edits").unwrap();
    let second = fixture.root.join(SECOND);
    fs::write(&second, b"B with newer writing").unwrap();
    let other_window = WorkspaceStore::new(fixture.store.last_file.clone());
    let opened = restore_campaign(&other_window).unwrap().unwrap();
    assert_eq!(opened.deletion_recovery, [NotePath(SOURCE.into())]);

    let fresh = DeleteNoteRequest {
        workspace: opened.workspace,
        operation_id: Uuid::new_v4(),
        ..request
    };
    assert!(matches!(
        delete_with(&other_window, fresh, |_| panic!("Trash should not run"), |_| Ok(())),
        Err(DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { paths, .. })) if paths == [NotePath(SOURCE.into())]
    ));

    fs::write(fixture.root.join(SOURCE), LABEL_BYTES).unwrap();
    let recovered = restore_campaign(&other_window).unwrap().unwrap();
    assert!(recovered.deletion_recovery.is_empty());
    assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), LINK_BYTES);
    assert_eq!(fs::read(second).unwrap(), b"B with newer writing");
    fixture.assert_target_intact();
}

#[test]
fn reopening_discards_a_partially_written_unpublished_stage() {
    let fixture = Fixture::new();
    let mut request = backlink_request(&fixture);
    let interrupted = delete_with(
        &fixture.store,
        request.clone(),
        |_| panic!("Trash should not run during staging"),
        |checkpoint| {
            if matches!(checkpoint, MutationCheckpoint::StageWritten) {
                let stage = fs::read_dir(&fixture.root)
                    .unwrap()
                    .filter_map(|entry| entry.ok().map(|entry| entry.path()))
                    .find(|path| fs::read(path).is_ok_and(|bytes| bytes == LABEL_BYTES))
                    .expect("staged source");
                fs::write(stage, &LABEL_BYTES[..5]).unwrap();
                return Err(WorkspaceError::recovery_needed());
            }
            Ok(())
        },
    );
    assert!(interrupted.is_err());
    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert!(reopened.deletion_recovery.is_empty());
    assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), LINK_BYTES);
    assert_eq!(fs::read_dir(&fixture.root).unwrap().count(), 3);
    fixture.assert_target_intact();

    request.workspace = reopened.workspace;
    delete_with(
        &fixture.store,
        request,
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();
}
