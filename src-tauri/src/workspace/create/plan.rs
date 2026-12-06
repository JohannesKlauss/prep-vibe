use std::fmt::Write as _;

use serde::Deserialize;

use super::super::{
    NotePath, WorkspaceError,
    draft::{RangeEdit, Source, range_text},
};
use super::{
    NoteType,
    title::{NoteTitle, escape_pfm, query_title},
};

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
        self.title.validate_target(&self.target, directory)?;
        self.title
            .validate_starter(self.note_type, &self.initial_markdown_lf)?;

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
