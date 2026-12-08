# Functional architecture

Use Scott Wlaschin’s approach to domain modeling: make illegal states unrepresentable and name each workflow step in the language of the domain. Use Debasish Ghosh’s principle of composition: small pure functions produce values that become inputs to larger decisions. The outer workflow supplies effects such as reading a draft or writing a note.

A type should tell its caller what has already been established. A `NoteTitle` has passed the title rules. A `MarkdownBlock` carries the source and selection needed to place it. Let total functions return domain values directly. For example, placing a valid block returns an edit and selection. When a step can fail, return a Byethrow `Result` with a domain error that tells the caller what happened.

A pure planner must produce the same plan from the same inputs. Generate a UUID, read the clock, or capture the editor state in the adapter, then pass the value to the planner. For example, a passage-anchor planner takes a candidate anchor as an argument. A property can supply any valid anchor and check the resulting edit without replacing a global.

## Example: plan a General note, then write it

This example uses one campaign directory. Parsing checks for control characters before trimming so a trailing newline cannot silently become a valid title. Planning checks the proposed filename against the supplied catalog. Both steps are pure. Only the injected `write` function touches the workspace.

```ts
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import * as v from "valibot";

const titleSchema = v.pipe(
  v.string(),
  v.check((raw) => !/[\\/\p{Cc}\uD800-\uDFFF]/u.test(raw)),
  v.trim(),
  v.nonEmpty(),
  v.check((title) => !title.startsWith(".")),
  v.brand("NoteTitle"),
);

type NoteTitle = v.InferOutput<typeof titleSchema>;
type GeneralNotePlan = { title: NoteTitle; target: `Notes/${string}.md` };

class InvalidNoteTitle extends ErrorFactory({
  name: "InvalidNoteTitle",
  message: "Choose a visible note title without slashes or control characters.",
}) {}

class NotePathTaken extends ErrorFactory({
  name: "NotePathTaken",
  fields: ErrorFactory.fields<{ target: GeneralNotePlan["target"] }>(),
  message: ({ target }) => `“${target}” already exists`,
}) {}

function planGeneralNote(raw: string, paths: readonly string[]) {
  function requireAvailable({ target }: GeneralNotePlan) {
    return paths.some((path) => path.normalize() === target.normalize())
      ? Result.fail(new NotePathTaken({ target }))
      : Result.succeed(undefined);
  }

  return Result.pipe(
    Result.parse(titleSchema, raw),
    Result.mapError((cause) => new InvalidNoteTitle({ cause })),
    Result.map((title): GeneralNotePlan => ({ title, target: `Notes/${title}.md` })),
    Result.andThrough(requireAvailable),
  );
}

function createGeneralNote<Receipt, WriteError>(
  raw: string,
  paths: readonly string[],
  write: (plan: GeneralNotePlan) => Result.ResultAsync<Receipt, WriteError>,
) {
  return Result.pipe(planGeneralNote(raw, paths), Result.andThen(write));
}
```

Read the pipeline in order. `parse` establishes the branded title. `mapError` gives a schema failure a domain name and keeps its cause. `map` builds a plan from a valid title. `andThrough` validates that plan and passes the same plan onward on success. `andThen` calls the next fallible step and propagates its result. An occupied path therefore reaches the caller with its target intact, and the workspace receives zero writes. The workspace must still check for a concurrent creation when it writes.

## Recovery and alternative strategies

Prefer a named `Result.pipe` for ordered fallible work, including recovery. Carry the value from reading through planning and applying the change. Unwrap at the point where the caller must choose a different action for each outcome. Place `orElse` around the step whose failure the alternative can handle. For example, when opening a note, a missing draft permits reading the saved note. A permissions error must reach the caller. A small exhaustive branch inside a named step keeps that policy visible.

```ts
const openNote = (path: NotePath) =>
  Result.pipe(
    readDraft(path),
    Result.orElse((error) =>
      error.name === "DraftMissing" ? readSavedNote(path) : Result.fail(error),
    ),
  );
```

Across an asynchronous boundary, correlate the receipt with the validated request actually sent. If the editor or catalog can change while the effect is pending, check the current state again before applying the plan. A native command may already have written when a malformed receipt arrives. Preserve that uncertainty in the error so recovery can choose a safe next step.

## Test the rule and its consequence

Use fast-check at the pure decision. This property would fail if the planner compared raw filenames and allowed two canonically equivalent spellings.

```ts
import fc from "fast-check";

const decomposableTitle = fc.string({ unit: fc.constantFrom("é", "Å", "ñ", "한"), minLength: 1 });

fc.assert(
  fc.property(decomposableTitle, (title) => {
    const target = `Notes/${title}.md`;
    const plan = planGeneralNote(title, [target.normalize("NFD")]);

    return (
      Result.isFailure(plan) && plan.error instanceof NotePathTaken && plan.error.target === target
    );
  }),
);
```

At the workflow, give `createGeneralNote` an occupied target and assert that `write` receives zero calls. Exercise input combinations in the pure property and effect ordering in the workflow test. The frontend check also prevents direct Svelte and Tauri runtime imports in the note planners, import planner, draft batch and conflict decisions, tab transitions, and workspace protocol.

## Byethrow documentation

For combinator semantics and more patterns, consult the official Markdown index and read the relevant page. Byethrow’s LLM integration guide describes the agent-skills option and the online documentation. Use the online Markdown in this repo. [Markdown index](https://praha-inc.github.io/byethrow/llms.txt) · [Agent skills and LLM integration](https://praha-inc.github.io/byethrow/guide/ecosystem/llm-integration#agent-skills-recommended)
