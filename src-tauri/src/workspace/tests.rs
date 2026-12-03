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
