use std::collections::BTreeMap;

use cap_std::fs::Dir;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::workspace) enum NoteType {
    General,
    Session,
    Npc,
    Pc,
    Room,
    Location,
    Item,
    Faction,
}

use NoteType::*;

const TYPES: [NoteType; 8] = [General, Session, Npc, Pc, Room, Location, Item, Faction];

impl NoteType {
    pub(super) fn slug(self) -> &'static str {
        self.details().0
    }

    pub(super) fn default_directory(self) -> &'static str {
        self.details().1
    }

    fn details(self) -> (&'static str, &'static str) {
        match self {
            General => ("general", "Notes"),
            Session => ("session", "Sessions"),
            Npc => ("npc", "NPCs"),
            Pc => ("pc", "PCs"),
            Room => ("room", "Rooms"),
            Location => ("location", "Locations"),
            Item => ("item", "Items"),
            Faction => ("faction", "Factions"),
        }
    }
}

pub(in crate::workspace) type CreateDirectories = BTreeMap<NoteType, String>;

pub(in crate::workspace) fn create_directories(root: &Dir) -> CreateDirectories {
    let mut directories: CreateDirectories = TYPES
        .iter()
        .map(|&kind| (kind, kind.default_directory().to_owned()))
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
        let Some(&kind) = TYPES
            .iter()
            .find(|kind| name.eq_ignore_ascii_case(kind.default_directory()))
        else {
            continue;
        };
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let canonical = kind.default_directory();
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
