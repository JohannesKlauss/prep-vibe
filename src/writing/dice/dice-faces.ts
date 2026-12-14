import type { DiceRoll, OrdinarySides } from "./dice-roll";

export type DiceFace =
  | Readonly<{ kind: "ordinary"; sides: OrdinarySides; value: number }>
  | Readonly<{ kind: "percentile-tens" | "percentile-units"; digit: number }>;

export function diceFaces(roll: DiceRoll): readonly DiceFace[] {
  const { sides } = roll.request;

  if (sides !== 100) {
    return roll.values.map((value) => ({ kind: "ordinary", sides, value }));
  }

  return roll.values.flatMap<DiceFace>((value) => {
    const digits = value % 100;

    return [
      { kind: "percentile-tens", digit: Math.floor(digits / 10) },
      { kind: "percentile-units", digit: digits % 10 },
    ];
  });
}

export function dieMeshSize(face: DiceFace): OrdinarySides {
  return face.kind === "ordinary" ? face.sides : 10;
}

export function dieMeshIndex(face: DiceFace): number {
  return (face.kind === "ordinary" ? face.value : face.digit || 10) - 1;
}

export function dieFaceLabel(face: DiceFace): string {
  switch (face.kind) {
    case "ordinary":
      return String(face.value);
    case "percentile-tens":
      return `${face.digit}0`;
    case "percentile-units":
      return String(face.digit);
  }
}
