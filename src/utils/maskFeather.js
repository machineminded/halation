// Fade a hard-edged inpaint mask outward: pixels that are painted stay fully
// opaque (1), and the value ramps linearly down to 0 over `radius` px of distance
// from the nearest painted pixel. Works in place on an RGBA ImageData whose red
// channel is the mask (white = repaint), the format uploadCanvasAndMask exports.

const INF = 1e20;

// Felzenszwalb & Huttenlocher 1-D squared-distance transform over f[0..n-1].
function edt1d(f, d, v, z, n) {
  let k = 0;
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

export function featherMaskImageData(imageData, radius) {
  const { width: w, height: h, data } = imageData;
  if (radius <= 0) return imageData;

  // Squared distance to the nearest painted pixel (0 inside the mask)
  const grid = new Float32Array(w * h);
  let any = false;
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4] >= 128) { grid[i] = 0; any = true; } else grid[i] = INF;
  }
  if (!any) return imageData; // nothing painted

  const n = Math.max(w, h);
  const f = new Float32Array(n), d = new Float32Array(n);
  const v = new Int32Array(n), z = new Float32Array(n + 1);
  for (let x = 0; x < w; x++) { // columns
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, d, v, z, h);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) { // rows
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, d, v, z, w);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
  }

  for (let i = 0; i < w * h; i++) {
    const dist = Math.sqrt(grid[i]);
    const value = dist === 0 ? 255 : Math.max(0, Math.round(255 * (1 - dist / radius)));
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = value;
    data[i * 4 + 3] = 255;
  }
  return imageData;
}
