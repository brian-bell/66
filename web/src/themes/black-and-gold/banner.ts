export function drawPittsburghSkyline(ctx: CanvasRenderingContext2D, w: number, h: number) {
  let seed = 66;
  function rand() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  function rect(x: number, y: number, width: number, height: number, color: string | CanvasGradient) {
    ctx.fillStyle = color;
    ctx.fillRect(
      Math.floor(x),
      Math.floor(y),
      Math.ceil(width),
      Math.ceil(height),
    );
  }
  const horizon = Math.floor(h * 0.76),
    sun = Math.round(w * 0.256),
    cy = Math.floor(h * 0.39),
    r = Math.round(h * 0.208);
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  ["#865221", "#f5a110", "#ffbf24", "#ffda68", "#fff3bd"].forEach((c, i) =>
    sky.addColorStop(i / 4, c),
  );
  rect(0, 0, w, h, sky);
  const glow = ctx.createRadialGradient(sun, cy, 0, sun, cy, r * 4);
  glow.addColorStop(0, "#fffba5");
  glow.addColorStop(1, "#ffbf1600");
  rect(0, 0, w, h, glow);
  for (let i = 0; i < w / 9; i++) {
    const x = rand() * w,
      y = rand() * cy,
      l = rand() * w * 0.14;
    if (Math.abs(x - sun) < r * 1.8) continue;
    for (let j = 0; j < 6; j++)
      rect(
        x + rand() * l * 0.55,
        y - rand() * 4,
        l * rand() * 0.6,
        1 + rand(),
        "#ffcf5370",
      );
    rect(x, y, l, 1, "#ffe6a1");
  }
  for (let y = -r; y <= r; y++) {
    const dx = Math.round(Math.sqrt(r * r - y * y));
    rect(sun - dx, cy + y, dx * 2 + 1, 1, "#fffbd6");
  }
  const layers = ["#d99227", "#ae701e", "#805421"] as const;
  for (let layer = 0; layer < layers.length; layer++) {
    let noise = 0;
    for (let x = 0; x < w; x++) {
      noise = noise * 0.86 + rand() - 0.5;
      const y =
        h * (0.47 + layer * 0.105 + Math.sin((x / w) * 10 + layer) * 0.065) +
        noise;
      rect(x, y, 1, horizon - y, layers[layer] ?? layers[0]);
    }
  }
  const black = "#121212";
  function building(left: number, top: number, width: number, color: string, style = "") {
    const x = Math.round(w * left),
      y = Math.round(h * top),
      size = Math.round(w * width);
    rect(x, y, size, horizon - y, color);
    rect(x, y, 1, horizon - y, "#ffbe31");
    const face = Math.ceil(size * 0.32);
    rect(x + 1, y, face, horizon - y, "#ffbe312c");
    for (let j = y + 2; j < horizon; j += 3) {
      for (let i = 2; i < size - 1; i += 2) {
        if (rand() < 0.26)
          rect(x + i, j, 1, 1, rand() < 0.6 ? "#ffca48" : "#aa711d");
      }
    }
    if (style === "spires") {
      for (const d of [0, Math.floor(size / 2), size - 2]) {
        rect(x + d, y - h * 0.075, 2, h * 0.08, color);
        rect(x + d + 1, y - h * 0.15, 1, h * 0.16, color);
      }
    } else if (style === "tower") {
      rect(x + 2, y - 2, size - 4, 2, color);
      rect(x + 3, y - 5, 1, 5, color);
      for (let i = 2; i < size; i += 3)
        rect(x + i, y, 1, horizon - y, black + "9c");
    } else rect(x + 1, y - 2, size * 0.47, 2, color);
  }
  for (let x = 0.39; x < 1; x += 0.031)
    building(x, 0.39 + rand() * 0.22, 0.045, "#694517");
  building(0.53, 0.32, 0.045, "#382813", "spires");
  building(0.595, 0.25, 0.045, "#342719");
  building(0.685, 0.16, 0.062, black, "tower");
  building(0.78, 0.29, 0.044, "#2e2519", "tower");
  building(0.87, 0.34, 0.055, "#3a2c17", "spires");
  for (let x = 0.44; x < 1; x += 0.04)
    building(x, 0.42 + rand() * 0.17, 0.047, "#251e14");
  for (let x = 0.5; x < 1; x += 0.053)
    building(x, 0.56 + rand() * 0.115, 0.061, black);
  rect(0, horizon - 2, w, 2, black);
  const water = ctx.createLinearGradient(0, horizon, 0, h);
  water.addColorStop(0, "#ef9c0d");
  water.addColorStop(1, "#433218");
  rect(0, horizon, w, h, water);
  for (let i = 0; i < w * 2; i++) {
    const y = horizon + rand() * (h - horizon),
      x = rand() * w;
    rect(x, y, rand() * 10, 1, x > w * 0.48 ? "#0d0e10aa" : "#ffbf3277");
    const a = rand() ** 3 * r * 2 * (rand() < 0.5 ? -1 : 1);
    rect(
      sun + a - 2,
      y,
      rand() * 6,
      1,
      Math.abs(a) < 5 ? "#fff4a3" : "#ffca3d",
    );
  }
  const deck = Math.floor(h * 0.69),
    top = Math.floor(h * 0.355),
    span = Math.floor(w * 0.32),
    first = Math.floor(w * 0.096);
  for (let x = 0; x < w; x++) {
    const t = (x - first) / span;
    const curve =
      t < 0
        ? -t * 2.7
        : t > 1
          ? Math.min(1, (t - 1) * 2.65)
          : 3.46 * t * (1 - t);
    const y = Math.floor(top + curve * (deck - top));
    if (x % 5 === 0) rect(x, y, 1, deck - y, black);
    rect(x, y, 1, 2, black);
    rect(x, y, 1, 1, "#ffc628");
  }
  for (const x of [first, first + span]) {
    rect(x - 3, top - 2, 6, deck - top + 8, black);
    rect(x - 2, top - 2, 2, deck - top + 2, "#ffbb0e");
    rect(x - 4, top - 2, 8, 1, black);
    rect(x - 5, deck + 3, 10, h * 0.15, black);
    rect(x - 6, deck + 3, 12, 2, "#60421c");
    for (let i = 0; i < 15; i++)
      rect(
        x - 6 + rand() * 6,
        deck + h * 0.19 + rand() * h * 0.16,
        rand() * 10,
        1,
        black + "99",
      );
  }
  rect(0, deck, w, 4, black);
  rect(0, deck, w, 1, "#ffcb31");
  for (let i = 0; i < w; i += 7) rect(i, deck + 2, 3, 1, "#aa6e10");
  const birds = [
    [0.34, 0.22],
    [0.38, 0.16],
    [0.4, 0.27],
  ] as const;
  for (const [x, y] of birds) {
    rect(x * w, y * h, 2, 1, black);
    rect(x * w + 2, y * h + 1, 1, 1, black);
    rect(x * w + 3, y * h, 2, 1, black);
  }
}
