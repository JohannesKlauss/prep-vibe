use super::draft::{EditStep, RangeEdit};
use super::*;

#[test]
fn a_new_store_restores_a_campaign_from_markdown_and_reports_lost_access() {
    let area = tempfile::tempdir().unwrap();
    let campaign_root = area.path().join("Glass Station");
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
                title: "Fallback".into()
            },
            NoteEntry {
                path: NotePath("Sessions/session.md".into()),
                title: "Signal at Glass Station".into(),
            },
            NoteEntry {
                path: NotePath("Setext.md".into()),
                title: "First <span>Second</span>".into(),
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
    assert_eq!(
        restore_campaign(&store).unwrap_err().kind,
        ErrorKind::FolderUnavailable
    );
}

#[cfg(unix)]
#[test]
fn an_outside_symlink_is_unavailable_even_when_it_replaces_a_catalogued_note() {
    let area = tempfile::tempdir().unwrap();
    let campaign_root = area.path().join("Campaign");
    let outside = area.path().join("Private.md");
    std::fs::create_dir(&campaign_root).unwrap();
    std::fs::write(&outside, "Private content").unwrap();
    std::fs::write(campaign_root.join("Session.md"), "# Session").unwrap();

    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, campaign_root.clone()).unwrap();
    let note = campaign.notes.into_iter().next().unwrap();
    std::fs::remove_file(campaign_root.join(&note.path.0)).unwrap();
    std::os::unix::fs::symlink(outside, campaign_root.join(&note.path.0)).unwrap();

    let result = read_note(&store, campaign.workspace, note.path);
    assert_eq!(result.unwrap_err().kind, ErrorKind::NoteUnavailable);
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
    let area = tempfile::tempdir().unwrap();
    let root = area.path().join("Campaign");
    fs::create_dir(&root).unwrap();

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
    let area = tempfile::tempdir().unwrap();
    let root = area.path().join("Campaign");
    fs::create_dir(&root).unwrap();
    let note = root.join("Session.md");
    let sibling = root.join("Sibling.md");
    fs::write(&note, "\u{feff}🛰a\r\nb\rc\n[link](<Odd%20Name.md>)").unwrap();
    fs::write(&sibling, b"Sibling\r\n").unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let path = NotePath("Session.md".into());
    let snapshot = read_note(&store, campaign.workspace.clone(), path.clone()).unwrap();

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
    let area = tempfile::tempdir().unwrap();
    let root = area.path().join("Campaign");
    fs::create_dir(&root).unwrap();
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
        assert_eq!(save(changes).unwrap_err().kind, ErrorKind::InvalidRequest);
        assert_eq!(fs::read(&note).unwrap(), original.as_bytes());
    }

    read_note(&store, campaign.workspace.clone(), path.clone()).unwrap();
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
    let area = tempfile::tempdir().unwrap();
    let root = area.path().join("Campaign");
    fs::create_dir(&root).unwrap();
    let note = root.join("Session.md");
    fs::write(&note, b"a\rX\nb").unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let campaign = open_campaign(&store, root).unwrap();
    let path = NotePath("Session.md".into());
    let snapshot = read_note(&store, campaign.workspace.clone(), path.clone()).unwrap();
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

    save(joined.revision, 2, 2, "X");
    assert_eq!(fs::read(&note).unwrap(), b"a\rX\nb");
}

#[test]
fn a_recovered_draft_is_reviewable_against_unreadable_external_bytes() {
    let area = tempfile::tempdir().unwrap();
    let root = area.path().join("Campaign");
    fs::create_dir(&root).unwrap();
    let file = root.join("Session.md");
    let path = NotePath("Session.md".into());
    fs::write(&file, "\u{feff}Draft\r\nNext\r").unwrap();
    let state = area.path().join("last.json");
    let store = WorkspaceStore::new(state.clone());
    let campaign = open_campaign(&store, root).unwrap();
    let base = read_note(&store, campaign.workspace.clone(), path.clone()).unwrap();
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
    let snapshot = read_note(&reopened, restored.workspace.clone(), path.clone()).unwrap();
    let conflict = serde_json::to_value(snapshot.recovery.unwrap()).unwrap();
    assert_eq!(conflict["externalMarkdown"], "External\u{fffd}");
    assert_eq!(conflict["draftMarkdown"], "\u{feff}Draft!\r\nNext\r");
    let id = serde_json::from_value(conflict["id"].clone()).unwrap();
    assert_eq!(
        apply_conflict_choice(&reopened, campaign.workspace, id, ConflictChoice::PrepVibe)
            .unwrap_err()
            .kind,
        ErrorKind::InvalidRequest
    );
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
    assert!(
        read_note(&reopened, restored.workspace, path)
            .unwrap()
            .recovery
            .is_none()
    );
}
