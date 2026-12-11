import { Result } from "@praha/byethrow";

function consecutiveRolls(count: number) {
  return Array.from({ length: count }, (_, index) => index + 1);
}

const catalog = {
  4: consecutiveRolls(4),
  6: consecutiveRolls(6),
  8: consecutiveRolls(8),
  10: consecutiveRolls(10),
  12: consecutiveRolls(12),
  20: consecutiveRolls(20),
  66: consecutiveRolls(6).flatMap((tens) => consecutiveRolls(6).map((ones) => tens * 10 + ones)),
  100: consecutiveRolls(100),
};

export type Die = keyof typeof catalog;

function isDie(value: number): value is Die {
  return Object.hasOwn(catalog, value);
}

export const dice: readonly Die[] = Object.keys(catalog).map(Number).filter(isDie);

export function rollValues(die: Die): readonly number[] {
  return catalog[die];
}

type RandomTableLayout = Readonly<{ columns: number; rows: number }>;

export function randomTableLayouts(die: Die): readonly RandomTableLayout[] {
  const count = rollValues(die).length;

  return [1, 2, 3, 4].flatMap((columns) =>
    count % columns === 0 ? [{ columns, rows: count / columns }] : [],
  );
}

function validLayout(die: Die, columns: number) {
  return randomTableLayouts(die).some((layout) => layout.columns === columns);
}

export type RandomTableInput = Readonly<{
  name: string;
  die: number;
  columns: number;
  entries: readonly string[];
}>;

export type RandomTableOutcome = Readonly<{ roll: number; text: string }>;

export type RandomTableError =
  | "invalid-die"
  | "invalid-name"
  | "invalid-outcomes"
  | "invalid-layout";

function isSingleLine(text: string) {
  return text.trim().length > 0 && !/[\r\n\u0085\u2028\u2029]/.test(text);
}

export class RandomTable {
  declare private readonly validated: true;

  private constructor(
    readonly name: string,
    readonly die: Die,
    readonly columns: number,
    readonly outcomes: readonly RandomTableOutcome[],
  ) {}

  static make(
    this: void,
    { name, die, columns, entries }: RandomTableInput,
  ): Result.Result<RandomTable, RandomTableError> {
    if (!isDie(die)) return Result.fail("invalid-die");

    if (!isSingleLine(name)) return Result.fail("invalid-name");

    const rolls = rollValues(die);

    if (
      entries.length !== rolls.length ||
      !rolls.every((_, index) => isSingleLine(entries[index] ?? ""))
    ) {
      return Result.fail("invalid-outcomes");
    }

    if (!validLayout(die, columns)) return Result.fail("invalid-layout");

    const outcomes = rolls.map((roll, index) => ({ roll, text: entries[index].trim() }));

    return Result.succeed(new RandomTable(name.trim(), die, columns, outcomes));
  }

  static setLayout(
    this: void,
    table: RandomTable,
    columns: number,
  ): Result.Result<RandomTable, "invalid-layout"> {
    if (!validLayout(table.die, columns)) return Result.fail("invalid-layout");

    return Result.succeed(new RandomTable(table.name, table.die, columns, table.outcomes));
  }
}

export const makeRandomTable = RandomTable.make;
export const setRandomTableLayout = RandomTable.setLayout;

export function selectRandomTableOutcome(
  table: RandomTable,
  sample: number,
): Result.Result<RandomTableOutcome, "invalid-sample"> {
  if (!(sample >= 0 && sample < 1)) return Result.fail("invalid-sample");

  return Result.succeed(table.outcomes[Math.floor(sample * table.outcomes.length)]);
}
