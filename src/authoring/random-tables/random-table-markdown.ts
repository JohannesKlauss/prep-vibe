import { Result } from "@praha/byethrow";
import { dice, makeRandomTable, rollValues, type RandomTable } from "./random-table";

const escapeText = (text: string) => text.replace(/[\\[\]{}<>'"`]/g, "\\$&");
const unescapeText = (text: string) => text.replace(/\\([\\[\]{}<>'"`])/g, "$1");

export const randomTableStarter = ":::RandomTable[Random table]\n\n:::";

export function randomTableSource({ name, columns, outcomes }: RandomTable) {
  return [
    `:::RandomTable[${escapeText(name)}]`,
    "",
    `Layout: ${columns}`,
    "",
    ...outcomes.map(({ roll, text }) => `${roll}. ${escapeText(text)}`),
    "",
    ":::",
  ].join("\n");
}

function readOutcomes(lines: readonly string[]) {
  const die = dice.find((value) => {
    const rolls = rollValues(value);

    return (
      rolls.length === lines.length &&
      rolls.every((roll, index) => lines[index].startsWith(`${roll}. `))
    );
  });

  if (die === undefined) return;

  const entries = rollValues(die).map((roll, index) =>
    unescapeText(lines[index].slice(`${roll}. `.length)),
  );

  return { die, entries };
}

export function readRandomTable(label: string, body: string) {
  const header = /^([\n\t ]*Layout:[\t ]+)(\d+)[\t ]*\n(?:[\t ]*\n)*/.exec(body);

  if (!header) return;

  const lines = body
    .slice(header[0].length)
    .replace(/(?:\n[\t ]*)+$/, "")
    .split("\n");

  const outcomes = readOutcomes(lines);

  if (!outcomes) return;

  const table = makeRandomTable({
    name: unescapeText(label),
    columns: Number(header[2]),
    ...outcomes,
  });

  if (Result.isSuccess(table)) {
    return { table: table.value, layoutOffset: header[1].length, layoutLength: header[2].length };
  }
}
