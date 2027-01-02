use super::*;

#[test]
fn recent_folders_restore_legacy_history_and_promote_reopened_campaigns() {
    let (area, first) = temporary_campaign("First");
    let first = first.canonicalize().unwrap();
    let second = area.path().join("Second");
    fs::create_dir(&second).unwrap();
    let state = area.path().join("last.json");
    fs::write(
        &state,
        serde_json::to_vec(&area.path().join("First")).unwrap(),
    )
    .unwrap();

    let store = WorkspaceStore::new(state.clone());
    let legacy = restore_campaign(&store).unwrap().unwrap();
    let other = open_campaign(&store, second.clone()).unwrap();
    let store = WorkspaceStore::new(state.clone());
    let entries = recent_folders(&store).unwrap();
    assert_eq!(
        entries,
        [
            (other.key, second.canonicalize().unwrap()),
            (legacy.key.clone(), first.clone())
        ]
    );

    let reopened = open_recent(&store, &legacy.key).unwrap();
    assert_eq!(reopened.key, legacy.key);
    let store = WorkspaceStore::new(state);
    assert_eq!(restore_campaign(&store).unwrap().unwrap().key, legacy.key);
    let entries = recent_folders(&store).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].1, first);
}

#[test]
fn choosing_a_folder_recovers_from_a_damaged_campaign_history() {
    let (area, root) = temporary_campaign("First");
    let state = area.path().join("last.json");
    fs::write(&state, "{").unwrap();
    let store = WorkspaceStore::new(state);
    assert!(matches!(
        restore_campaign(&store),
        Err(WorkspaceError::RecoveryNeeded { .. })
    ));
    let selected = open_campaign(&store, root).unwrap();
    assert_eq!(restore_campaign(&store).unwrap().unwrap().key, selected.key);
}

#[test]
fn unavailable_recent_folder_preserves_the_active_campaign_and_history() {
    let (area, first) = temporary_campaign("First");
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let missing = open_campaign(&store, first.clone()).unwrap();
    let second = area.path().join("Second");
    fs::create_dir(&second).unwrap();
    fs::write(second.join("Scene.md"), "Here").unwrap();
    let current = open_campaign(&store, second).unwrap();
    let history = recent_folders(&store).unwrap();
    fs::rename(first, area.path().join("Moved")).unwrap();

    for key in [&missing.key[..], "unknown"] {
        assert!(matches!(
            open_recent(&store, key),
            Err(WorkspaceError::FolderUnavailable { .. })
        ));
    }
    assert_eq!(recent_folders(&store).unwrap(), history);
    assert_eq!(
        read_note(&store, current.workspace, NotePath("Scene.md".into()))
            .unwrap()
            .markdown_lf,
        "Here"
    );
}

#[test]
fn recent_folders_keep_only_the_ten_latest_campaigns() {
    let area = tempfile::tempdir().unwrap();
    let store = WorkspaceStore::new(area.path().join("last.json"));
    let mut keys = Vec::new();
    for number in 0..11 {
        let root = area.path().join(number.to_string());
        fs::create_dir(&root).unwrap();
        keys.push(open_campaign(&store, root).unwrap().key);
    }
    let entries = recent_folders(&store).unwrap();
    assert_eq!(
        entries.into_iter().map(|(key, _)| key).collect::<Vec<_>>(),
        keys[1..].iter().rev().cloned().collect::<Vec<_>>()
    );
    assert!(open_recent(&store, &keys[0]).is_err());
}
