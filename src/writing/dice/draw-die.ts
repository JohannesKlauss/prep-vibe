import { dieFaceLabel, dieMeshIndex, dieMeshSize, type DiceFace } from "./dice-faces";
import { dieMeshes, type DieMesh, type NumeralTop, type Vec3 } from "./die-meshes";

const canvasSize = 280;
const scale = 116;
const tau = 2 * Math.PI;
const numeralDepth = 0.027 * scale;

type FaceNumeral = { label: string; underline: boolean };

type NumberedFace = { indices: readonly number[]; numeral: FaceNumeral; top?: NumeralTop };

const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const unit = (v: Vec3): Vec3 => {
  const length = Math.hypot(...v);

  return [v[0] / length, v[1] / length, v[2] / length];
};

const light = unit([-0.42, 0.58, 0.78]);

function center(points: readonly Vec3[]): Vec3 {
  const sum = points.reduce<Vec3>((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [0, 0, 0]);

  return [sum[0] / points.length, sum[1] / points.length, sum[2] / points.length];
}

function rotate([x, y, z]: Vec3, pitch: number, yaw: number): Vec3 {
  const raised = Math.cos(pitch) * y - Math.sin(pitch) * z;
  const depth = Math.sin(pitch) * y + Math.cos(pitch) * z;

  return [
    Math.cos(yaw) * x + Math.sin(yaw) * depth,
    raised,
    -Math.sin(yaw) * x + Math.cos(yaw) * depth,
  ];
}

function screenPoint([x, y]: Vec3) {
  return [canvasSize / 2 + x * scale, canvasSize / 2 - y * scale] as const;
}

function faceBasis(vertices: readonly Vec3[], { indices, top }: NumberedFace) {
  const points = indices.map((index) => vertices[index]);
  const origin = center(points);
  const edge = subtract(points[1], points[0]);
  const normal = unit(cross(edge, subtract(points[2], points[0])));

  const right = unit(
    top ? cross(subtract(center(top.map((index) => vertices[index])), origin), normal) : edge,
  );

  const up = cross(normal, right);

  return { points, origin, normal, right, up };
}

function labelFor(die: DiceFace, index: number) {
  const value = index + 1;

  if (die.kind !== "ordinary") return dieFaceLabel({ ...die, digit: value % 10 });

  return value <= die.sides ? dieFaceLabel({ ...die, value }) : "";
}

function drawNumeral(
  ctx: CanvasRenderingContext2D,
  { origin, normal, right, up }: ReturnType<typeof faceBasis>,
  { label, underline }: FaceNumeral,
  lighting: number,
) {
  const [x, y] = screenPoint(origin);
  const ink = `hsl(36 57% ${72 + 22 * lighting}%)`;
  const relief = `hsl(30 34% ${25 + 23 * lighting}%)`;
  ctx.save();
  ctx.clip();
  ctx.font = "600 39px Georgia";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const fraction of [0, 0.33, 0.66, 1]) {
    const depth = fraction * numeralDepth;
    ctx.setTransform(
      right[0],
      -right[1],
      -up[0],
      up[1],
      x + normal[0] * depth,
      y - normal[1] * depth,
    );
    ctx.fillStyle = fraction === 1 ? ink : relief;
    ctx.fillText(label, 0, 1);

    if (underline) ctx.fillRect(-8, 17, 16, 2.4);
  }

  ctx.restore();
}

function drawFace(
  ctx: CanvasRenderingContext2D,
  vertices: readonly Vec3[],
  face: NumberedFace,
  hue: number,
) {
  const basis = faceBasis(vertices, face);
  const { normal, points } = basis;

  if (normal[2] <= 0.01) return;

  const lighting = Math.max(0, dot(normal, light));
  const outline = points.map(screenPoint);
  ctx.beginPath();

  for (const [x, y] of outline) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = `hsl(${hue} 24% ${15 + 31 * lighting}%)`;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = `hsl(${hue} 27% ${36 + 34 * lighting}%)`;
  ctx.stroke();

  if (face.numeral.label) drawNumeral(ctx, basis, face.numeral, lighting);
}

function numberFaces(mesh: DieMesh, die: DiceFace): NumberedFace[] {
  return mesh.faces.map((indices, index) => ({
    indices,
    numeral: {
      label: labelFor(die, index),
      underline: mesh.underlinedNumerals?.includes(index + 1) ?? false,
    },
    top: mesh.numeralTops?.[index],
  }));
}

function rotateTowardsOverhead(vertices: readonly Vec3[], index: number, progress: number) {
  const spin = (1 - progress) ** 2.4 * tau;
  const pitch = spin * (1.3 + (index % 3) / 5);
  const yaw = spin * (1.1 + (index % 2) / 3);

  return vertices.map((vertex) => rotate(vertex, pitch, yaw));
}

function diePainter(ctx: CanvasRenderingContext2D, die: DiceFace, index: number) {
  const mesh = dieMeshes[dieMeshSize(die)];
  const faces = numberFaces(mesh, die);
  const { right, up, normal } = faceBasis(mesh.vertices, faces[dieMeshIndex(die)]);

  const oriented = mesh.vertices.map((vertex): Vec3 => [
    dot(vertex, right),
    dot(vertex, up),
    dot(vertex, normal),
  ]);

  const hue = die.kind === "percentile-tens" || index % 2 === 0 ? 268 : 39;

  return (progress: number) => {
    const rotated = rotateTowardsOverhead(oriented, index, progress);
    ctx.clearRect(0, 0, canvasSize, canvasSize);
    faces.forEach((face) => drawFace(ctx, rotated, face, hue));
  };
}

function animateDie(paint: (progress: number) => void, duration: number, onFailure: () => void) {
  const start = performance.now();
  let frame = 0;

  function draw(now: number) {
    const progress = duration ? Math.min(1, (now - start) / duration) : 1;

    try {
      paint(progress);

      if (progress < 1) frame = requestAnimationFrame(draw);
    } catch {
      onFailure();
    }
  }

  draw(start);

  return () => cancelAnimationFrame(frame);
}

type DieAnimation = { die: DiceFace; index: number; duration: number };

export function paintDie(
  canvas: HTMLCanvasElement,
  { die, index, duration }: DieAnimation,
  onFailure: () => void,
) {
  try {
    const ctx = canvas.getContext("2d");

    if (!ctx) {
      onFailure();

      return;
    }

    canvas.width = canvasSize;
    canvas.height = canvasSize;

    return animateDie(diePainter(ctx, die, index), duration, onFailure);
  } catch {
    onFailure();
  }
}
