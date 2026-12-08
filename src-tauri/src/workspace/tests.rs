use super::draft::{EditStep, RangeEdit};
use super::*;

fn temporary_campaign(name: &str) -> (tempfile::TempDir, PathBuf) {
    let area = tempfile::tempdir().unwrap();
    let root = area.path().join(name);
    fs::create_dir(&root).unwrap();
    (area, root)
}

fn editable_snapshot(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    path: NotePath,
) -> Snapshot {
    let DraftOpen::Ready { snapshot } = open_draft(store, workspace, path).unwrap() else {
        panic!("expected a draft ready for editing");
    };
    snapshot
}

#[test]
fn a_new_store_restores_a_campaign_from_markdown_and_reports_lost_access() {
    let (area, campaign_root) = temporary_campaign("Glass Station");
    let store_path = area.path().join("data").join("last.json");
    std::fs::create_dir_all(campaign_root.join("Sessions")).unwrap();
    std::fs::write(
        campaign_root.join("Sessions").join("session.md"),
        "\u{feff}---\r\ntype: session\r---\n# Signal at **Glass Station**\r\n\rRead this.\n",
    )
    .unwrap();
    std::fs::write(campaign_root.join("Fallback.MD"), "Plain text").unwrap();
    std::fs::write(
        campaign_root.join("Setext.md"),
        "First\n<span>Second</span>\n======\n",
    )
    .unwrap();

    let store = WorkspaceStore::new(store_path.clone());
    assert!(restore_campaign(&store).unwrap().is_none());
    open_campaign(&store, campaign_root.clone()).unwrap();

    let store = WorkspaceStore::new(store_path);
    let restored = restore_campaign(&store).unwrap().unwrap();
    assert_eq!(
        restored.notes,
        [
            NoteEntry {
                path: NotePath("Fallback.MD".into()),
                title: "Fallback".into(),
                yaml_frontmatter_lf: None,
            },
            NoteEntry {
                path: NotePath("Sessions/session.md".into()),
                title: "Signal at Glass Station".into(),
                yaml_frontmatter_lf: Some("type: session\n".into()),
            },
            NoteEntry {
                path: NotePath("Setext.md".into()),
                title: "First <span>Second</span>".into(),
                yaml_frontmatter_lf: None,
            },
        ],
    );
    let snapshot = read_note(
        &store,
        restored.workspace,
        NotePath("Sessions/session.md".into()),
    )
    .unwrap();
    assert_eq!(
        snapshot.markdown_lf,
        "---\ntype: session\n---\n# Signal at **Glass Station**\n\nRead this.\n"
    );
    assert_eq!(
        snapshot.line_endings,
        [
            LineEnding::Crlf,
            LineEnding::Cr,
            LineEnding::Lf,
            LineEnding::Crlf,
            LineEnding::Cr,
            LineEnding::Lf
        ],
    );

    std::fs::rename(&campaign_root, area.path().join("Moved")).unwrap();
    assert!(matches!(
        restore_campaign(&store),
        Err(WorkspaceError::FolderUnavailable { .. })
    ));
}

#[cfg(unix)]
#[test]
fn an_outside_symlink_is_unavailable_even_when_it_replaces_a_catalogued_note() {
    let (area, campaign_root) = temporary_campaign("Campaign");
    let outside = area.path().join("Private.md");
    std::fs::write(&outside, "Private content").unwrap();
    std::fs::write(campaign_root.join("Session.md"), "# Session").unwrap();

    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, campaign_root.clone()).unwrap();
    let note = campaign.notes.into_iter().next().unwrap();
    std::fs::remove_file(campaign_root.join(&note.path.0)).unwrap();
    std::os::unix::fs::symlink(outside, campaign_root.join(&note.path.0)).unwrap();

    let result = read_note(&store, campaign.workspace, note.path);
    assert!(matches!(
        result,
        Err(WorkspaceError::NoteUnavailable { .. })
    ));
}

#[test]
fn the_catalog_distinguishes_frontmatter_from_thematic_breaks() {
    #[derive(Deserialize)]
    struct Case {
        name: String,
        source: String,
        title: Option<String>,
    }

    let cases: Vec<Case> =
        serde_json::from_str(include_str!("../../../test/fixtures/frontmatter.json")).unwrap();
    let (area, root) = temporary_campaign("Campaign");

    for case in &cases {
        fs::write(root.join(format!("{}.md", case.name)), &case.source).unwrap();
    }

    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();

    for case in cases {
        let path = format!("{}.md", case.name);
        let entry = campaign
            .notes
            .iter()
            .find(|entry| entry.path.0 == path)
            .unwrap();
        assert_eq!(entry.title, case.title.unwrap_or(case.name), "{path}");
    }
}

#[test]
fn an_ordered_draft_preserves_the_bom_and_unedited_bytes() {
    let (area, root) = temporary_campaign("Campaign");
    let note = root.join("Session.md");
    let sibling = root.join("Sibling.md");
    fs::write(&note, "\u{feff}🛰a\r\nb\rc\n[link](<Odd%20Name.md>)").unwrap();
    fs::write(&sibling, b"Sibling\r\n").unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let path = NotePath("Session.md".into());
    let snapshot = editable_snapshot(&store, campaign.workspace.clone(), path.clone());

    let receipt = save_draft(
        &store,
        DraftChanges {
            workspace: campaign.workspace.clone(),
            path: path.clone(),
            base: snapshot.revision,
            steps: vec![
                EditStep {
                    changes: vec![
                        RangeEdit {
                            from_utf16: 3,
                            to_utf16: 4,
                            insert_lf: String::new(),
                            line_endings: vec![],
                        },
                        RangeEdit {
                            from_utf16: 7,
                            to_utf16: 7,
                            insert_lf: "!".into(),
                            line_endings: vec![],
                        },
                    ],
                },
                EditStep {
                    changes: vec![RangeEdit {
                        from_utf16: 4,
                        to_utf16: 4,
                        insert_lf: "\n".into(),
                        line_endings: vec![LineEnding::Crlf],
                    }],
                },
            ],
        },
    )
    .unwrap();

    assert_eq!(
        fs::read(&note).unwrap(),
        "\u{feff}🛰ab\r\n\rc!\n[link](<Odd%20Name.md>)".as_bytes()
    );
    assert_eq!(fs::read(&sibling).unwrap(), b"Sibling\r\n");
    assert_eq!(
        read_note(&store, campaign.workspace, path)
            .unwrap()
            .revision,
        receipt.revision
    );
}

#[test]
fn invalid_ranges_and_stale_revisions_leave_the_file_untouched() {
    let (area, root) = temporary_campaign("Campaign");
    let note = root.join("Session.md");
    let original = "🛰\r\nOutside";
    fs::write(&note, original).unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let path = NotePath("Session.md".into());
    let insert = |from_utf16, to_utf16| RangeEdit {
        from_utf16,
        to_utf16,
        insert_lf: "x".into(),
        line_endings: vec![],
    };
    let save = |changes| {
        save_draft(
            &store,
            DraftChanges {
                workspace: campaign.workspace.clone(),
                path: path.clone(),
                base: Revision::of(original.as_bytes()),
                steps: vec![EditStep { changes }],
            },
        )
    };

    for changes in [
        vec![insert(1, 2)],
        vec![insert(2, 4), insert(3, 5)],
        vec![insert(2, 100)],
        vec![RangeEdit {
            insert_lf: "\n".into(),
            ..insert(0, 0)
        }],
    ] {
        assert!(matches!(
            save(changes),
            Err(WorkspaceError::InvalidRequest { .. })
        ));
        assert_eq!(fs::read(&note).unwrap(), original.as_bytes());
    }

    editable_snapshot(&store, campaign.workspace.clone(), path.clone());
    fs::write(&note, b"External edit\n").unwrap();
    let error = save(vec![insert(0, 0)]).unwrap_err();
    let payload = serde_json::to_value(error).unwrap();
    assert_eq!(payload["kind"], "conflict");
    assert_eq!(payload["conflict"]["externalMarkdown"], "External edit\n");
    assert_eq!(payload["conflict"]["draftMarkdown"], "x🛰\r\nOutside");
    assert_eq!(fs::read(&note).unwrap(), b"External edit\n");
}

#[test]
fn an_adjacent_cr_and_lf_keep_their_separate_offsets_for_the_live_draft() {
    let (area, root) = temporary_campaign("Campaign");
    let note = root.join("Session.md");
    fs::write(&note, b"a\rX\nb").unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let path = NotePath("Session.md".into());
    let snapshot = editable_snapshot(&store, campaign.workspace.clone(), path.clone());
    let save = |base, from_utf16, to_utf16, text: &str| {
        save_draft(
            &store,
            DraftChanges {
                workspace: campaign.workspace.clone(),
                path: path.clone(),
                base,
                steps: vec![EditStep {
                    changes: vec![RangeEdit {
                        from_utf16,
                        to_utf16,
                        insert_lf: text.into(),
                        line_endings: vec![],
                    }],
                }],
            },
        )
        .unwrap()
    };

    let joined = save(snapshot.revision, 2, 3, "");
    assert_eq!(fs::read(&note).unwrap(), b"a\r\nb");

    let current = read_note(&store, campaign.workspace.clone(), path.clone()).unwrap();
    assert_eq!(current.revision, joined.revision);
    assert_eq!(current.line_endings, [LineEnding::Cr, LineEnding::Lf]);
    let second_break = current.markdown_lf.find('b').unwrap() as u32 - 1;
    save(current.revision, second_break, second_break, "X");
    assert_eq!(fs::read(&note).unwrap(), b"a\rX\nb");
}

#[test]
fn a_recovered_draft_is_reviewable_against_unreadable_external_bytes() {
    let (area, root) = temporary_campaign("Campaign");
    let file = root.join("Session.md");
    let path = NotePath("Session.md".into());
    fs::write(&file, "\u{feff}Draft\r\nNext\r").unwrap();
    let state = area.path().join("last.json");
    let store = WorkspaceStore::new(state.clone());
    let campaign = open_campaign(&store, root).unwrap();
    let base = editable_snapshot(&store, campaign.workspace.clone(), path.clone());
    recover_draft(
        &store,
        DraftChanges {
            workspace: campaign.workspace.clone(),
            path: path.clone(),
            base: base.revision,
            steps: vec![EditStep {
                changes: vec![RangeEdit {
                    from_utf16: 5,
                    to_utf16: 5,
                    insert_lf: "!".into(),
                    line_endings: vec![],
                }],
            }],
        },
    )
    .unwrap();
    fs::write(&file, b"External\xff").unwrap();

    let reopened = WorkspaceStore::new(state);
    let restored = restore_campaign(&reopened).unwrap().unwrap();
    let DraftOpen::NeedsReview { conflict } =
        open_draft(&reopened, restored.workspace.clone(), path.clone()).unwrap()
    else {
        panic!("expected a recovered draft");
    };
    let conflict = serde_json::to_value(conflict).unwrap();
    assert_eq!(conflict["externalMarkdown"], "External\u{fffd}");
    assert_eq!(conflict["draftMarkdown"], "\u{feff}Draft!\r\nNext\r");
    let id = serde_json::from_value(conflict["id"].clone()).unwrap();
    assert!(matches!(
        apply_conflict_choice(&reopened, campaign.workspace, id, ConflictChoice::PrepVibe),
        Err(WorkspaceError::InvalidRequest { .. })
    ));
    assert_eq!(fs::read(&file).unwrap(), b"External\xff");

    apply_conflict_choice(
        &reopened,
        restored.workspace.clone(),
        id,
        ConflictChoice::PrepVibe,
    )
    .unwrap();
    assert_eq!(
        fs::read(&file).unwrap(),
        "\u{feff}Draft!\r\nNext\r".as_bytes()
    );
    editable_snapshot(&reopened, restored.workspace, path);
}

#[test]
fn keeping_a_recovered_draft_recreates_deleted_parent_directories() {
    let (area, root) = temporary_campaign("Campaign");
    let path = NotePath("Sessions/Archive/Session.md".into());
    let file = root.join(&path.0);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, "\u{feff}Opening\r\nNext\r").unwrap();

    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root.clone()).unwrap();
    let base = editable_snapshot(&store, campaign.workspace.clone(), path.clone());
    recover_draft(
        &store,
        DraftChanges {
            workspace: campaign.workspace.clone(),
            path: path.clone(),
            base: base.revision,
            steps: vec![EditStep {
                changes: vec![RangeEdit {
                    from_utf16: 7,
                    to_utf16: 7,
                    insert_lf: "!".into(),
                    line_endings: vec![],
                }],
            }],
        },
    )
    .unwrap();
    fs::remove_dir_all(root.join("Sessions")).unwrap();

    let DraftOpen::NeedsReview { conflict } =
        open_draft(&store, campaign.workspace.clone(), path.clone()).unwrap()
    else {
        panic!("expected a recovered draft");
    };
    let review = serde_json::to_value(conflict).unwrap();
    assert_eq!(review["externalState"], "missing");
    let id = serde_json::from_value(review["id"].clone()).unwrap();
    apply_conflict_choice(
        &store,
        campaign.workspace.clone(),
        id,
        ConflictChoice::PrepVibe,
    )
    .unwrap();
    assert_eq!(
        fs::read(&file).unwrap(),
        "\u{feff}Opening!\r\nNext\r".as_bytes()
    );

    fs::write(&file, b"Later external edit").unwrap();
    assert_eq!(
        editable_snapshot(&store, campaign.workspace, path).markdown_lf,
        "Later external edit"
    );
}

#[test]
fn a_preview_read_leaves_retry_free_to_save_an_unchanged_note() {
    let (area, root) = temporary_campaign("Campaign");
    let file = root.join("Session.md");
    let path = NotePath("Session.md".into());
    fs::write(&file, b"Opening").unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let base = editable_snapshot(&store, campaign.workspace.clone(), path.clone());
    let pending = || DraftChanges {
        workspace: campaign.workspace.clone(),
        path: path.clone(),
        base: base.revision.clone(),
        steps: vec![EditStep {
            changes: vec![RangeEdit {
                from_utf16: 7,
                to_utf16: 7,
                insert_lf: "!".into(),
                line_endings: vec![],
            }],
        }],
    };
    recover_draft(&store, pending()).unwrap();

    let preview = read_note(&store, campaign.workspace.clone(), path.clone()).unwrap();
    assert_eq!(preview.markdown_lf, "Opening");
    save_draft(&store, pending()).unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"Opening!");
}

#[test]
fn a_committed_recovery_copy_stays_retired_after_an_external_edit() {
    use std::os::unix::fs::PermissionsExt;

    let (area, root) = temporary_campaign("Campaign");
    let state = area.path().join("state");
    let file = root.join("Session.md");
    let path = NotePath("Session.md".into());
    fs::write(&file, b"Opening").unwrap();
    let store = WorkspaceStore::new(state.join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let base = editable_snapshot(&store, campaign.workspace.clone(), path.clone());
    let pending = || DraftChanges {
        workspace: campaign.workspace.clone(),
        path: path.clone(),
        base: base.revision.clone(),
        steps: vec![EditStep {
            changes: vec![RangeEdit {
                from_utf16: 7,
                to_utf16: 7,
                insert_lf: "!".into(),
                line_endings: vec![],
            }],
        }],
    };
    recover_draft(&store, pending()).unwrap();
    let recovery_directory = fs::read_dir(state.join("recovery"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::set_permissions(&recovery_directory, fs::Permissions::from_mode(0o555)).unwrap();
    let saved = save_draft(&store, pending());
    fs::set_permissions(&recovery_directory, fs::Permissions::from_mode(0o755)).unwrap();
    saved.unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"Opening!");
    fs::write(&file, b"External").unwrap();

    let reopened = WorkspaceStore::new(state.join("last.json"));
    let restored = restore_campaign(&reopened).unwrap().unwrap();
    let snapshot = editable_snapshot(&reopened, restored.workspace, path);
    assert_eq!(snapshot.markdown_lf, "External");
}

#[test]
fn a_repeated_choice_acknowledges_the_original_resolution_without_rewriting() {
    let (area, root) = temporary_campaign("Campaign");
    let file = root.join("Session.md");
    let path = NotePath("Session.md".into());
    fs::write(&file, b"Opening").unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let base = editable_snapshot(&store, campaign.workspace.clone(), path.clone());
    fs::write(&file, b"External").unwrap();
    let result = save_draft(
        &store,
        DraftChanges {
            workspace: campaign.workspace.clone(),
            path,
            base: base.revision,
            steps: vec![EditStep {
                changes: vec![RangeEdit {
                    from_utf16: 7,
                    to_utf16: 7,
                    insert_lf: "!".into(),
                    line_endings: vec![],
                }],
            }],
        },
    );
    let Err(WorkspaceError::Conflict { conflict }) = result else {
        panic!("expected a conflict");
    };
    let wire = serde_json::to_value(conflict).unwrap();
    let id = serde_json::from_value(wire["id"].clone()).unwrap();
    let accepted = apply_conflict_choice(
        &store,
        campaign.workspace.clone(),
        id,
        ConflictChoice::PrepVibe,
    )
    .unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"Opening!");
    fs::write(&file, b"Newer external").unwrap();

    let retry =
        apply_conflict_choice(&store, campaign.workspace, id, ConflictChoice::External).unwrap();
    assert_eq!(
        serde_json::to_value(retry).unwrap(),
        serde_json::to_value(accepted).unwrap()
    );
    assert_eq!(fs::read(&file).unwrap(), b"Newer external");
}

#[test]
fn a_legacy_recovery_copy_can_still_be_reviewed_and_kept() {
    let (area, root) = temporary_campaign("Campaign");
    let file = root.join("Session.md");
    let path = NotePath("Session.md".into());
    fs::write(&file, b"External").unwrap();
    let state = area.path().join("state");
    let recovery_directory = state.join("recovery").join(digest(
        fs::canonicalize(&root)
            .unwrap()
            .as_os_str()
            .as_encoded_bytes(),
    ));
    fs::create_dir_all(&recovery_directory).unwrap();
    let legacy = recovery_directory.join(format!("{}.md", digest(b"Session.md")));
    fs::write(&legacy, "\u{feff}Legacy\r\nDraft").unwrap();
    let store = WorkspaceStore::new(state.join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();

    let DraftOpen::NeedsReview { conflict } =
        open_draft(&store, campaign.workspace.clone(), path.clone()).unwrap()
    else {
        panic!("expected a legacy recovery review");
    };
    let payload = serde_json::to_value(conflict).unwrap();
    assert_eq!(payload["draftMarkdown"], "\u{feff}Legacy\r\nDraft");
    let id = serde_json::from_value(payload["id"].clone()).unwrap();
    apply_conflict_choice(
        &store,
        campaign.workspace.clone(),
        id,
        ConflictChoice::PrepVibe,
    )
    .unwrap();
    assert_eq!(
        fs::read(&file).unwrap(),
        "\u{feff}Legacy\r\nDraft".as_bytes()
    );
    assert_eq!(
        editable_snapshot(&store, campaign.workspace, path).markdown_lf,
        "Legacy\nDraft"
    );
}

#[test]
fn a_missing_note_with_a_recovered_draft_reports_recovery_when_creating() {
    let (area, root) = temporary_campaign("Campaign");
    let path = NotePath("Notes/Opening Scene.md".into());
    let file = root.join(&path.0);
    fs::create_dir(root.join("Notes")).unwrap();
    fs::write(&file, "Opening").unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let base = editable_snapshot(&store, campaign.workspace.clone(), path.clone());
    recover_draft(
        &store,
        DraftChanges {
            workspace: campaign.workspace.clone(),
            path: path.clone(),
            base: base.revision,
            steps: vec![EditStep {
                changes: vec![RangeEdit {
                    from_utf16: 7,
                    to_utf16: 7,
                    insert_lf: "!".into(),
                    line_endings: vec![],
                }],
            }],
        },
    )
    .unwrap();
    fs::remove_file(&file).unwrap();

    let request = new_note_request(&campaign.workspace, Uuid::new_v4());
    assert!(matches!(
        create_note(&store, request),
        Err(WorkspaceError::RecoveryNeeded { message }) if message.contains("recovered draft")
    ));
    assert!(!file.exists());
    let DraftOpen::NeedsReview { conflict } = open_draft(&store, campaign.workspace, path).unwrap()
    else {
        panic!("expected a recovered draft");
    };
    assert_eq!(
        serde_json::to_value(conflict).unwrap()["draftMarkdown"],
        "Opening!"
    );
}

#[test]
fn new_note_sync_failure_rolls_back_both_files_and_allows_retry() {
    let (area, root) = temporary_campaign("Campaign");
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root.clone()).unwrap();
    let id = Uuid::new_v4();
    let request = new_note_request(&campaign.workspace, id);
    let result = create::create_note_with_sync(&store, request, |directory| {
        assert!(directory.symlink_metadata("Opening Scene.md").is_ok());
        assert!(
            directory
                .symlink_metadata(format!(".prep-vibe-new-{id}.tmp"))
                .is_ok()
        );
        Err(draft::write_failed())
    });

    assert!(matches!(result, Err(WorkspaceError::WriteFailed { .. })));
    assert_eq!(fs::read_dir(root.join("Notes")).unwrap().count(), 0);
    let created = create_note(&store, new_note_request(&campaign.workspace, id)).unwrap();
    assert_eq!(
        fs::read(root.join(&created.path.0)).unwrap(),
        created.markdown_lf.as_bytes()
    );
    assert_eq!(fs::read_dir(root.join("Notes")).unwrap().count(), 1);
}

#[test]
fn new_note_rollback_preserves_an_external_edit() {
    let (area, root) = temporary_campaign("Campaign");
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root.clone()).unwrap();
    let request = new_note_request(&campaign.workspace, Uuid::new_v4());
    let result = create::create_note_with_sync(&store, request, |directory| {
        directory
            .write("Opening Scene.md", b"External edit")
            .unwrap();
        Err(draft::write_failed())
    });

    assert!(matches!(result, Err(WorkspaceError::RecoveryNeeded { .. })));
    assert_eq!(
        fs::read(root.join("Notes/Opening Scene.md")).unwrap(),
        b"External edit"
    );
    assert_eq!(fs::read_dir(root.join("Notes")).unwrap().count(), 1);
}

fn new_note_request(workspace: &WorkspaceHandle, id: Uuid) -> NewNoteRequest {
    serde_json::from_value(serde_json::json!({
        "operationId": id,
        "workspace": workspace,
        "title": "Opening Scene",
        "target": "Notes/Opening Scene.md",
        "noteType": "general",
        "initialMarkdownLf": "<!-- prep-vibe: pfm-v1 -->\n\n# Opening Scene\n\n"
    }))
    .unwrap()
}

#[test]
fn new_note_validates_typed_target_and_preserves_a_late_collision() {
    let (area, root) = temporary_campaign("Campaign");
    fs::create_dir(root.join("rooms")).unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root.clone()).unwrap();
    let starter =
        "---\ntype: room\n---\n<!-- prep-vibe: pfm-v1 -->\n\n# Dépôt 冷蔵\n\n## Features\n\n";
    let request = serde_json::json!({
        "operationId": Uuid::new_v4(),
        "workspace": campaign.workspace,
        "title": "Dépôt 冷蔵",
        "target": "rooms/Dépôt 冷蔵.md",
        "noteType": "room",
        "initialMarkdownLf": starter
    });

    for (field, invalid_value) in [
        ("noteType", serde_json::json!("npc")),
        ("target", serde_json::json!("Notes/Dépôt 冷蔵.md")),
        ("title", serde_json::json!("Other")),
        (
            "initialMarkdownLf",
            serde_json::json!(starter.replace("type: room", "type: npc")),
        ),
        (
            "initialMarkdownLf",
            serde_json::json!(starter.replace("pfm-v1", "pfm-v2")),
        ),
    ] {
        let mut invalid = request.clone();
        invalid[field] = invalid_value;
        assert!(matches!(
            create_note(&store, serde_json::from_value(invalid).unwrap()),
            Err(WorkspaceError::InvalidRequest { .. })
        ));
    }
    assert_eq!(fs::read_dir(root.join("rooms")).unwrap().count(), 0);

    let path = root.join("rooms/Dépôt 冷蔵.md");
    fs::write(&path, "Claimed independently.").unwrap();
    assert!(matches!(
        create_note(&store, serde_json::from_value(request.clone()).unwrap()),
        Err(WorkspaceError::PathTaken { .. })
    ));
    assert_eq!(fs::read(&path).unwrap(), b"Claimed independently.");

    fs::remove_file(&path).unwrap();
    let failed = create::create_note_with_sync(
        &store,
        serde_json::from_value(request.clone()).unwrap(),
        |_| Err(draft::write_failed()),
    );
    assert!(matches!(failed, Err(WorkspaceError::WriteFailed { .. })));
    assert_eq!(fs::read_dir(root.join("rooms")).unwrap().count(), 0);

    let created = create_note(&store, serde_json::from_value(request).unwrap()).unwrap();
    assert_eq!(created.markdown_lf, starter);
    assert_eq!(fs::read(&path).unwrap(), starter.as_bytes());
    assert_eq!(fs::read_dir(root.join("rooms")).unwrap().count(), 1);
}

fn unicode_room_request(store: &WorkspaceStore, root: &Path) -> (serde_json::Value, &'static str) {
    fs::create_dir_all(root.join("Sessions")).unwrap();
    fs::create_dir_all(root.join("NPCs")).unwrap();
    fs::write(root.join("NPCs/Écho [船] #2?.md"), "# An existing NPC").unwrap();
    fs::create_dir(root.join("rooms")).unwrap();
    fs::write(
        root.join("Sessions/Draft.md"),
        "\u{feff}🛰 @Écho [船] #2?\r\n",
    )
    .unwrap();

    let campaign = open_campaign(store, root.to_owned()).unwrap();
    let snapshot = editable_snapshot(
        store,
        campaign.workspace.clone(),
        NotePath("Sessions/Draft.md".into()),
    );
    const STARTER: &str = "---\ntype: room\n---\n<!-- prep-vibe: pfm-v1 -->\n\n# Écho \\[船\\] \\#2?\n\n## First impression\n\nTypeScript owns this body.\n";
    let request = serde_json::json!({
        "operationId": Uuid::new_v4().to_string(),
        "draft": {"workspace": campaign.workspace, "path": snapshot.path, "base": snapshot.revision, "steps": []},
        "plan": {
            "noteType": "room",
            "initialMarkdownLf": STARTER,
            "target": "rooms/Écho [船] #2?.md",
            "title": "Écho [船] #2?",
            "destination": "../rooms/%C3%89cho%20%5B%E8%88%B9%5D%20%232%3F.md",
            "linkEdit": {"fromUtf16": 3, "toUtf16": 16, "insertLf": "[Écho \\[船\\] #2?](<../rooms/%C3%89cho%20%5B%E8%88%B9%5D%20%232%3F.md>)", "lineEndings": []}
        }
    });
    (request, STARTER)
}

#[test]
fn create_and_link_rejects_an_inconsistent_room_plan() {
    let (area, root) = temporary_campaign("Campaign");
    let store = WorkspaceStore::new(area.path().join("support/last.json"));
    let (request, starter) = unicode_room_request(&store, &root);
    let draft = root.join("Sessions/Draft.md");
    for (field, invalid_value) in [
        ("noteType", serde_json::json!("npc")),
        ("target", serde_json::json!("Locations/Écho [船] #2?.md")),
        ("destination", serde_json::json!("../NPCs/Elsewhere.md")),
        (
            "linkEdit",
            serde_json::json!({
                "fromUtf16": 1, "toUtf16": 16,
                "insertLf": request["plan"]["linkEdit"]["insertLf"],
                "lineEndings": []
            }),
        ),
        (
            "initialMarkdownLf",
            serde_json::json!(starter.replace("type: room", "type: npc")),
        ),
        (
            "initialMarkdownLf",
            serde_json::json!(starter.replace("pfm-v1", "pfm-v2")),
        ),
        (
            "initialMarkdownLf",
            serde_json::json!(starter.replace("# Écho", "# Other")),
        ),
    ] {
        let mut invalid = request.clone();
        invalid["plan"][field] = invalid_value;
        assert!(
            matches!(
                create_and_link(&store, serde_json::from_value(invalid).unwrap()),
                Err(WorkspaceError::InvalidRequest { .. })
            ),
            "expected rejection for {field}"
        );
        assert_eq!(
            fs::read(&draft).unwrap(),
            "\u{feff}🛰 @Écho [船] #2?\r\n".as_bytes()
        );
        assert_eq!(fs::read_dir(root.join("rooms")).unwrap().count(), 0);
    }
}

#[test]
fn create_and_link_writes_the_exact_room_starter_and_relative_destination() {
    let (area, root) = temporary_campaign("Campaign");
    let state = area.path().join("support/last.json");
    let store = WorkspaceStore::new(state.clone());
    let (request, starter) = unicode_room_request(&store, &root);
    let draft = root.join("Sessions/Draft.md");
    let receipt = create_and_link(&store, serde_json::from_value(request).unwrap()).unwrap();
    let expected =
        "\u{feff}🛰 [Écho \\[船\\] #2?](<../rooms/%C3%89cho%20%5B%E8%88%B9%5D%20%232%3F.md>)\r\n";
    assert_eq!(fs::read(&draft).unwrap(), expected.as_bytes());
    assert_eq!(
        fs::read(root.join("rooms/Écho [船] #2?.md")).unwrap(),
        starter.as_bytes(),
    );
    let reopened = WorkspaceStore::new(state);
    let restored = restore_campaign(&reopened).unwrap().unwrap();
    assert!(
        restored
            .notes
            .iter()
            .any(|note| note.path == receipt.path && note.title == "Écho [船] #2?")
    );
    let source = editable_snapshot(
        &reopened,
        restored.workspace,
        NotePath("Sessions/Draft.md".into()),
    );
    assert_eq!(source.revision, receipt.revision);
}

const CREATE_QUERY: &str = "Opening @Archive";
const ROOM_STARTER: &str =
    "---\ntype: room\n---\n<!-- prep-vibe: pfm-v1 -->\n\n# Archive\n\n## First impression\n\n";
const GENERAL_STARTER: &str = "<!-- prep-vibe: pfm-v1 -->\n\n# Archive\n\n";

fn archive_request(store: &WorkspaceStore, root: &Path, legacy: bool) -> (CreateRequest, String) {
    let path = NotePath("Draft.md".into());
    fs::write(root.join(&path.0), CREATE_QUERY).unwrap();
    let campaign = open_campaign(store, root.to_owned()).unwrap();
    let snapshot = editable_snapshot(store, campaign.workspace.clone(), path);
    let (kind, starter) = if legacy {
        (create::NoteType::General, GENERAL_STARTER)
    } else {
        (create::NoteType::Room, ROOM_STARTER)
    };
    let directory = &campaign.create_directories[&kind];
    let target = format!("{directory}/Archive.md");
    let insert = format!("[Archive](<{target}>)");
    let request = serde_json::from_value(serde_json::json!({
        "operationId": Uuid::new_v4(),
        "draft": {"workspace": campaign.workspace, "path": snapshot.path, "base": snapshot.revision, "steps": []},
        "plan": {
            "target": target,
            "title": "Archive",
            "noteType": kind,
            "initialMarkdownLf": starter,
            "destination": target,
            "linkEdit": {"fromUtf16": 8, "toUtf16": 16, "insertLf": insert, "lineEndings": []}
        }
    }))
    .unwrap();
    (request, target)
}

#[test]
fn create_and_link_keeps_a_concurrently_claimed_room_and_the_source_query() {
    use create::CreateCheckpoint::IntentRecorded;

    let (area, root) = temporary_campaign("Campaign");
    let store = WorkspaceStore::new(area.path().join("support/last.json"));
    let (request, target) = archive_request(&store, &root, false);
    let result = create::create_with_checkpoint(&store, request, |checkpoint| {
        if checkpoint == IntentRecorded {
            fs::create_dir(root.join("Rooms")).unwrap();
            fs::write(root.join(&target), "Another writer's room").unwrap();
        }
        Ok(())
    });

    assert!(matches!(result, Err(WorkspaceError::PathTaken { path }) if path.0 == target));
    assert_eq!(
        fs::read_to_string(root.join(target)).unwrap(),
        "Another writer's room"
    );
    assert_eq!(
        fs::read_to_string(root.join("Draft.md")).unwrap(),
        CREATE_QUERY
    );
}

fn remove_type_from_journal(support: &Path) {
    // The General-only journal stored the same paths and bytes without a type.
    let journal = fs::read_dir(support.join("create-intents"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let mut intent: serde_json::Value =
        serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    intent.as_object_mut().unwrap().remove("note_type").unwrap();
    fs::write(journal, serde_json::to_vec(&intent).unwrap()).unwrap();
}

fn assert_recovered_archive(stop: create::CreateCheckpoint, legacy: bool) {
    let (area, root) = temporary_campaign("Campaign");
    let support = area.path().join("support");
    let state = support.join("last.json");
    let store = WorkspaceStore::new(state.clone());
    let (request, target) = archive_request(&store, &root, legacy);

    let result = create::create_with_checkpoint(&store, request, |checkpoint| {
        if checkpoint != stop {
            return Ok(());
        }
        if legacy {
            remove_type_from_journal(&support);
        }
        Err(WorkspaceError::recovery_needed())
    });
    assert!(matches!(result, Err(WorkspaceError::RecoveryNeeded { .. })));

    let reopened = WorkspaceStore::new(state);
    for _ in 0..2 {
        let campaign = restore_campaign(&reopened).unwrap().unwrap();
        assert_eq!(
            campaign
                .notes
                .iter()
                .filter(|note| note.path.0 == target)
                .count(),
            1
        );
        assert_eq!(
            fs::read_to_string(root.join("Draft.md")).unwrap(),
            format!("Opening [Archive](<{target}>)")
        );
        let markdown = if legacy {
            GENERAL_STARTER
        } else {
            ROOM_STARTER
        };
        assert_eq!(fs::read(root.join(&target)).unwrap(), markdown.as_bytes());
    }
}

#[test]
fn reopen_finishes_room_and_legacy_general_intents_after_each_durable_write() {
    use create::CreateCheckpoint::{IntentRecorded, SourceWritten, TargetPublished};

    for stop in [IntentRecorded, TargetPublished, SourceWritten] {
        assert_recovered_archive(stop, false);
        assert_recovered_archive(stop, true);
    }
}

#[test]
fn restored_catalog_reports_the_directory_spelling_recreated_by_a_prepared_intent() {
    let (area, root) = temporary_campaign("Campaign");
    let state = area.path().join("support/last.json");
    let rooms = root.join("rooms");
    fs::create_dir(&rooms).unwrap();
    let store = WorkspaceStore::new(state.clone());
    let (request, target) = archive_request(&store, &root, false);
    let result = create::create_with_checkpoint(&store, request, |checkpoint| {
        assert!(checkpoint == create::CreateCheckpoint::IntentRecorded);
        fs::remove_dir(&rooms).unwrap();
        Err(WorkspaceError::recovery_needed())
    });
    assert!(matches!(result, Err(WorkspaceError::RecoveryNeeded { .. })));

    let reopened = WorkspaceStore::new(state);
    let campaign = restore_campaign(&reopened).unwrap().unwrap();
    assert_eq!(
        campaign.create_directories[&create::NoteType::Room],
        "rooms"
    );
    assert_eq!(
        read_note(&reopened, campaign.workspace, NotePath(target))
            .unwrap()
            .markdown_lf,
        ROOM_STARTER
    );
}
