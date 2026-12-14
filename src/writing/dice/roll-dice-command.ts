import { Result } from "@praha/byethrow";
import type {
  ArgumentProblem,
  Invocation,
  PaletteCommand,
} from "../command-palette/command-palette";
import { DiceRequest, formatDiceRequest } from "./dice-roll";

type ArgumentCommand = Extract<PaletteCommand, { kind: "arguments" }>;

export function rollDiceCommand(start: (request: DiceRequest) => void): ArgumentCommand {
  function prepare(raw: string): Result.Result<Invocation, ArgumentProblem> {
    if (!raw) return Result.fail({ kind: "missing-arguments", message: "Enter a roll like 2d20." });

    const parsed = DiceRequest.parse(raw);

    if (Result.isFailure(parsed)) {
      return Result.fail({
        kind: "invalid-arguments",
        message: "Enter a single roll with 1 to 20 dice, like 2d20.",
      });
    }

    const request = parsed.value;

    return Result.succeed({
      label: `Roll ${formatDiceRequest(request)}`,
      run: () => start(request),
    });
  }

  return {
    id: "roll-dice",
    kind: "arguments",
    label: "Roll Dice",
    verb: "roll",
    usage: "roll 2d20",
    prepare,
    prepareBare(input) {
      const prepared = prepare(input);

      if (Result.isSuccess(prepared)) return prepared.value;
    },
  };
}
