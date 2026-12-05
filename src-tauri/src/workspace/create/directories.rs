use std::collections::BTreeMap;

use cap_std::fs::Dir;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::workspace) enum NoteType {
    General,
    Session,
    Npc,
    Room,
    Location,
    Item,
    Faction,
}

use NoteType::*;

const TYPES: [(NoteType, &str, &str); 7] = [
    (General, "general", "Notes"),
    (Session, "session", "Sessions"),
    (Npc, "npc", "NPCs"),
    (Room, "room", "Rooms"),
    (Location, "location", "Locations"),
    (Item, "item", "Items"),
    (Faction, "faction", "Factions"),
];

impl NoteType {
    pub(super) fn slug(self) -> &'static str {
        TYPES[self as usize].1
    }

    pub(super) fn default_directory(self) -> &'static str {
        TYPES[self as usize].2
    }
}

pub(in crate::workspace) type CreateDirectories = BTreeMap<NoteType, String>;

pub(in crate::workspace) fn create_directories(root: &Dir) -> CreateDirectories {
    let mut directories: CreateDirectories = TYPES
        .iter()
        .map(|&(kind, _, name)| (kind, name.to_owned()))
        .collect();
    let mut existing = BTreeMap::<NoteType, String>::new();
    for entry in root
        .entries()
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
    {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Some(&(kind, _, canonical)) = TYPES
            .iter()
            .find(|&&(_, _, canonical)| name.eq_ignore_ascii_case(canonical))
        else {
            continue;
        };
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let alternate = name != canonical;
        if existing
            .get(&kind)
            .is_none_or(|current| (alternate, &name) < (current != canonical, current))
        {
            existing.insert(kind, name);
        }
    }
    directories.extend(existing);
    directories
}
