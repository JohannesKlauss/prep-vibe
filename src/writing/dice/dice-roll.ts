import { Result } from "@praha/byethrow";

const ordinarySides = [2, 4, 6, 8, 10, 12, 20] as const;

export type OrdinarySides = (typeof ordinarySides)[number];

const diceSides = [...ordinarySides, 100] as const;

export type DiceSides = (typeof diceSides)[number];

type DiceRequestError = "invalid-notation" | "too-many-dice" | "unsupported-sides";

type DiceSampleError = "wrong-sample-count" | "invalid-sample";

export class DiceRequest {
  declare private readonly validated: true;

  private constructor(
    readonly count: number,
    readonly sides: DiceSides,
  ) {}

  static parse(this: void, raw: string): Result.Result<DiceRequest, DiceRequestError> {
    const match = /^([1-9][0-9]*)?d([1-9][0-9]*)$/i.exec(raw.trim());

    if (!match) return Result.fail("invalid-notation");

    const count = Number(match[1] ?? "1");

    if (count > 20) return Result.fail("too-many-dice");

    const sides = diceSides.find((value) => value === Number(match[2]));

    if (sides === undefined) return Result.fail("unsupported-sides");

    return Result.succeed(new DiceRequest(count, sides));
  }
}

export function formatDiceRequest(request: DiceRequest): string {
  const count = request.count === 1 ? "" : request.count;

  return `${count}d${request.sides}`;
}

class DiceRoll {
  declare private readonly computed: true;

  private constructor(
    readonly request: DiceRequest,
    readonly values: readonly number[],
  ) {}

  get total(): number {
    return this.values.reduce((total, value) => total + value, 0);
  }

  static resolve(
    this: void,
    request: DiceRequest,
    samples: readonly number[],
  ): Result.Result<DiceRoll, DiceSampleError> {
    if (samples.length !== request.count) return Result.fail("wrong-sample-count");

    const values: number[] = [];

    for (const sample of samples) {
      if (!(sample >= 0 && sample < 1)) return Result.fail("invalid-sample");
      values.push(1 + Math.floor(sample * request.sides));
    }

    return Result.succeed(new DiceRoll(request, values));
  }
}

export const resolveDiceRoll = DiceRoll.resolve;

export type { DiceRoll };
