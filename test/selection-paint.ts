export async function selectionIsPainted(element: HTMLElement) {
  const { page } = await import("vitest/browser");
  const screenshot = await page.screenshot({ element, save: false });

  const image = new Image();
  image.src = "data:image/png;base64," + screenshot;
  await image.decode();

  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = getComputedStyle(element).getPropertyValue("--selection").trim();
  context.fillRect(0, 0, 1, 1);
  const [selectionPixel] = new Uint32Array(context.getImageData(0, 0, 1, 1).data.buffer);
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const pixels = new Uint32Array(data.buffer);
  let matches = 0;

  for (const pixel of pixels) {
    if (pixel === selectionPixel) {
      matches++;
    }
  }

  return matches > pixels.length / 3;
}
