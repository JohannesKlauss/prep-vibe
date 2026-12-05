use std::fmt::Write as _;

use serde::Deserialize;

use super::super::{
    NotePath, WorkspaceError,
    draft::{RangeEdit, Source, range_text},
};
use super::NoteType;

#[derive(Deserialize)]
#[serde(transparent)]
pub(super) struct NoteTitle(String);

impl NoteTitle {
    pub(super) fn matches_target(&self, target: &NotePath, directory: &str) -> bool {
        query_title(&self.0) == Some(self.0.as_str())
            && target.0 == format!("{directory}/{}.md", self.0)
    }

    pub(super) fn matches_preamble(&self, note_type: NoteType, markdown: &str) -> bool {
        let heading = escape_pfm(&self.0).replace('#', "\\#");
        let heading = format!("<!-- prep-vibe: pfm-v1 -->\n\n# {heading}\n\n");
        let preamble = if note_type == NoteType::General {
            heading
        } else {
            format!("---\ntype: {}\n---\n{heading}", note_type.slug())
        };
        markdown.starts_with(&preamble) && !markdown.contains('\r')
    }
}

#[derive(Deserialize)]
#[serde(transparent)]
struct MarkdownDestination(String);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct CreatePlan {
    pub(super) target: NotePath,
    title: NoteTitle,
    destination: MarkdownDestination,
    pub(super) link_edit: RangeEdit,
    pub(super) note_type: NoteType,
    pub(super) initial_markdown_lf: String,
}

impl CreatePlan {
    pub(super) fn validate(
        &self,
        source: &NotePath,
        pending: &Source,
        directory: &str,
    ) -> Result<(), WorkspaceError> {
        let invalid = WorkspaceError::invalid_request;
        let query = range_text(&pending.markdown_lf, &self.link_edit)?
            .strip_prefix('@')
            .ok_or_else(invalid)?;
        let title = query_title(query).ok_or_else(invalid)?;
        if title != self.title.0 || self.target == *source {
            return Err(invalid());
        }
        if !self.title.matches_target(&self.target, directory)
            || !self
                .title
                .matches_preamble(self.note_type, &self.initial_markdown_lf)
        {
            return Err(invalid());
        }

        let destination = relative_destination(source, &self.target);
        if destination != self.destination.0 || !self.matches_link() {
            return Err(invalid());
        }
        Ok(())
    }

    fn matches_link(&self) -> bool {
        let link = format!("[{}](<{}>)", escape_pfm(&self.title.0), self.destination.0);
        self.link_edit.insert_lf == link && self.link_edit.line_endings.is_empty()
    }
}

fn query_title(query: &str) -> Option<&str> {
    let title = query.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let valid_title = !title.is_empty() && !title.starts_with('.');
    let invalid_char = query
        .chars()
        .any(|c| matches!(c, '/' | '\\') || c.is_control());
    (valid_title && !invalid_char).then_some(title)
}

fn relative_destination(source: &NotePath, target: &NotePath) -> String {
    let mut from = source.0.split('/').peekable();
    let mut to = target.0.split('/').peekable();
    let mut levels = source.0.bytes().filter(|byte| *byte == b'/').count();
    while levels != 0 && from.peek() == to.peek() {
        from.next();
        to.next();
        levels -= 1;
    }

    let mut destination = "../".repeat(levels);
    for (index, segment) in to.enumerate() {
        if index != 0 {
            destination.push('/');
        }
        encode_segment(&mut destination, segment);
    }
    destination
}

fn encode_segment(destination: &mut String, segment: &str) {
    for byte in segment.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            destination.push(char::from(byte));
        } else {
            write!(destination, "%{byte:02X}").expect("writing to a string cannot fail");
        }
    }
}

fn escape_pfm(text: &str) -> String {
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
