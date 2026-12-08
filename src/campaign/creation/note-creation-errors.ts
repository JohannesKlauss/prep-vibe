import { ErrorFactory } from "@praha/error-factory";
import type { NotePath, NoteTitle } from "../../workspace/campaign-workspace";

export class InvalidNoteTitleError extends ErrorFactory({
  name: "InvalidNoteTitleError",
  message: "The entered title is invalid.",
}) {}

export class InvalidNoteQueryRangeError extends ErrorFactory({
  name: "InvalidNoteQueryRangeError",
  message: "The query range does not match the current note.",
}) {}

export class InvalidNoteTargetError extends ErrorFactory({
  name: "InvalidNoteTargetError",
  message: "This note directory is unavailable.",
}) {}

export class NotePathTakenError extends ErrorFactory({
  name: "NotePathTakenError",
  fields: ErrorFactory.fields<{ target: NotePath }>(),
  message: ({ target }) => `“${target}” already exists`,
}) {}

export class NoteTitleTakenError extends ErrorFactory({
  name: "NoteTitleTakenError",
  fields: ErrorFactory.fields<{ title: NoteTitle }>(),
  message: ({ title }) => `A note titled “${title}” already exists.`,
}) {}
