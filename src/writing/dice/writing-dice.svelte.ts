import { Result } from "@praha/byethrow";
import { formatDiceRequest, resolveDiceRoll, type DiceRequest, type DiceRoll } from "./dice-roll";

type DicePresentation =
  | { kind: "idle" }
  | { kind: "failed" }
  | { kind: "rolling" | "revealed" | "finished"; roll: DiceRoll };

export function writingDice(sample: () => number) {
  let presentation = $state.raw<DicePresentation>({ kind: "idle" });

  function start(request: DiceRequest): void {
    const samples = Array.from({ length: request.count }, () => sample());
    const result = resolveDiceRoll(request, samples);

    presentation = Result.isSuccess(result)
      ? { kind: "rolling", roll: result.value }
      : { kind: "failed" };
  }

  function reveal(roll: DiceRoll): void {
    if (presentation.kind === "rolling" && presentation.roll === roll) {
      presentation = { kind: "revealed", roll };
    }
  }

  function activeRoll(): DiceRoll | undefined {
    if (presentation.kind === "rolling" || presentation.kind === "revealed") {
      return presentation.roll;
    }
  }

  function finish(roll: DiceRoll): void {
    if (activeRoll() === roll) presentation = { kind: "finished", roll };
  }

  function reset(): void {
    presentation = { kind: "idle" };
  }

  return {
    get active() {
      return activeRoll();
    },
    get announcement() {
      if (presentation.kind === "failed") return "Couldn't roll dice.";

      if (presentation.kind === "revealed" || presentation.kind === "finished") {
        const { roll } = presentation;

        return `Rolled ${formatDiceRequest(roll.request)}. Result ${roll.total}.`;
      }

      return "";
    },
    start,
    reveal,
    finish,
    reset,
  };
}
