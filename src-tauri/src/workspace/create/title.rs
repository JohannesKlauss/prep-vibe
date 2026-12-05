use serde::Deserialize;

use super::super::{NotePath, WorkspaceError};
use super::NoteType;

#[derive(Deserialize)]
#[serde(transparent)]
pub(super) struct NoteTitle(pub(super) String);

impl NoteTitle {
    pub(super) fn validate_target(
        &self,
        target: &NotePath,
        directory: &str,
    ) -> Result<(), WorkspaceError> {
        let valid_title = query_title(&self.0) == Some(self.0.as_str());
        let matches_path = target.0 == format!("{directory}/{}.md", self.0);
        (valid_title && matches_path)
            .then_some(())
            .ok_or_else(WorkspaceError::invalid_request)
    }

    pub(super) fn validate_starter(
        &self,
        note_type: NoteType,
        markdown: &str,
    ) -> Result<(), WorkspaceError> {
        let heading = escape_pfm(&self.0).replace('#', "\\#");
        let heading = format!("<!-- prep-vibe: pfm-v1 -->\n\n# {heading}\n\n");
        let preamble = if note_type == NoteType::General {
            heading
        } else {
            format!("---\ntype: {}\n---\n{heading}", note_type.slug())
        };
        (markdown.starts_with(&preamble) && !markdown.contains('\r'))
            .then_some(())
            .ok_or_else(WorkspaceError::invalid_request)
    }
}

pub(super) fn query_title(query: &str) -> Option<&str> {
    let title = query.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let valid_title = !title.is_empty() && !title.starts_with('.');
    let invalid_char = query
        .chars()
        .any(|c| matches!(c, '/' | '\\') || c.is_control());
    (valid_title && !invalid_char).then_some(title)
}

pub(super) fn escape_pfm(text: &str) -> String {
    let mut escaped = String::new();
    for (offset, c) in text.char_indices() {
        let entity = c == '&' && {
            let tail = &text[offset + 1..];
            tail.strip_prefix('#')
                .unwrap_or(tail)
                .split_once(';')
                .is_some_and(|(name, _)| {
                    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                })
        };
        if entity || "\\_`*~$[]{}<>^|:".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}
