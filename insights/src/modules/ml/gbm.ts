/**
 * Gradient-boosted decision trees for yes/no outcomes — pure, deterministic,
 * serialisable to JSON, unit-tested. Logistic loss with Newton leaf values,
 * quantile split points, shallow trees. Every node keeps its value so a
 * prediction can be split into per-feature contributions (Saabas): bias plus
 * contributions equals the model's log-odds exactly.
 */

export type Node = { v: number; f?: number; t?: number; l?: number; r?: number; gain?: number };
export type Tree = Node[];
export type Gbm = { base: number; trees: Tree[]; lr: number; features: number };
export type Options = { trees?: number; depth?: number; lr?: number; minLeaf?: number; bins?: number; lambda?: number };

export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const logit = (p: number) => Math.log(p / (1 - p));

/** Split candidates per feature: up to `bins` − 1 quantile midpoints. */
export function thresholds(X: number[][], bins: number): number[][] {
  const f = X[0]?.length ?? 0;
  return Array.from({ length: f }, (_, j) => {
    const vals = [...new Set(X.map((r) => r[j]))].sort((a, b) => a - b);
    if (vals.length <= 1) return [];
    if (vals.length <= bins) return vals.slice(1).map((v, i) => (vals[i] + v) / 2);
    const out = new Set<number>();
    for (let b = 1; b < bins; b++) {
      const i = Math.floor((b / bins) * vals.length);
      if (i > 0 && i < vals.length) out.add((vals[i - 1] + vals[i]) / 2);
    }
    return [...out].sort((a, b) => a - b);
  });
}

export function train(X: number[][], y: number[], o: Options = {}): { model: Gbm; gain: number[] } {
  const T = o.trees ?? 120, depth = o.depth ?? 3, lr = o.lr ?? 0.1, minLeaf = o.minLeaf ?? 20, lambda = o.lambda ?? 1;
  const n = X.length, nf = X[0]?.length ?? 0;
  const mean = Math.min(1 - 1e-6, Math.max(1e-6, y.reduce((a, b) => a + b, 0) / Math.max(1, n)));
  const base = logit(mean);
  const th = thresholds(X, o.bins ?? 16);
  // Bin index per value: index of the first threshold above it.
  const bin = X.map((row) => row.map((v, j) => { const t = th[j]; let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (v > t[m]) lo = m + 1; else hi = m; } return lo; }));
  const F = new Float64Array(n).fill(base);
  const gainTotal = new Array(nf).fill(0);
  const trees: Tree[] = [];
  for (let k = 0; k < T; k++) {
    const g = new Float64Array(n), h = new Float64Array(n);
    for (let i = 0; i < n; i++) { const p = sigmoid(F[i]); g[i] = y[i] - p; h[i] = Math.max(1e-6, p * (1 - p)); }
    const tree: Tree = [];
    const build = (idx: number[], d: number): number => {
      let G = 0, H = 0;
      for (const i of idx) { G += g[i]; H += h[i]; }
      const node: Node = { v: (lr * G) / (H + lambda) };
      const at = tree.push(node) - 1;
      if (d >= depth || idx.length < 2 * minLeaf) return at;
      let best = { gain: 1e-9, f: -1, b: -1 };
      const parent = (G * G) / (H + lambda);
      for (let j = 0; j < nf; j++) {
        const nb = th[j].length + 1;
        if (nb < 2) continue;
        const hg = new Float64Array(nb), hh = new Float64Array(nb), hc = new Int32Array(nb);
        for (const i of idx) { const b = bin[i][j]; hg[b] += g[i]; hh[b] += h[i]; hc[b]++; }
        let gl = 0, hl = 0, cl = 0;
        for (let b = 0; b < nb - 1; b++) {
          gl += hg[b]; hl += hh[b]; cl += hc[b];
          const cr = idx.length - cl;
          if (cl < minLeaf || cr < minLeaf) continue;
          const gr = G - gl, hr = H - hl;
          const gain = (gl * gl) / (hl + lambda) + (gr * gr) / (hr + lambda) - parent;
          if (gain > best.gain) best = { gain, f: j, b };
        }
      }
      if (best.f < 0) return at;
      const L: number[] = [], R: number[] = [];
      for (const i of idx) (bin[i][best.f] <= best.b ? L : R).push(i);
      node.f = best.f; node.t = th[best.f][best.b]; node.gain = best.gain;
      gainTotal[best.f] += best.gain;
      node.l = build(L, d + 1);
      node.r = build(R, d + 1);
      return at;
    };
    build(Array.from({ length: n }, (_, i) => i), 0);
    trees.push(tree);
    for (let i = 0; i < n; i++) F[i] += leaf(tree, X[i]).v;
  }
  return { model: { base, trees, lr, features: nf }, gain: gainTotal };
}

function leaf(tree: Tree, x: number[]): Node {
  let n = tree[0];
  while (n.f != null) n = tree[x[n.f] <= n.t! ? n.l! : n.r!];
  return n;
}

export const rawScore = (m: Gbm, x: number[]) => m.trees.reduce((a, t) => a + leaf(t, x).v, m.base);
export const predict = (m: Gbm, x: number[]) => sigmoid(rawScore(m, x));

/** Log-odds = bias + Σ contributions (one per feature). */
export function contributions(m: Gbm, x: number[]): { bias: number; contrib: number[] } {
  const c = new Array(m.features).fill(0);
  let bias = m.base;
  for (const t of m.trees) {
    let n = t[0];
    bias += n.v;
    while (n.f != null) { const next = t[x[n.f] <= n.t! ? n.l! : n.r!]; c[n.f] += next.v - n.v; n = next; }
  }
  return { bias, contrib: c };
}

// ───────── calibration and metrics ─────────

/** Platt scaling: p' = σ(a·logit + b), fitted by Newton's method on held-out data. */
export function platt(scores: number[], y: number[]): { a: number; b: number } {
  const loss = (a: number, b: number) => scores.reduce((acc, s, i) => {
    const z = a * s + b; // stable log(1 + e^z) − y·z
    return acc + (z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z))) - y[i] * z;
  }, 0);
  let a = 1, b = 0, cur = loss(a, b);
  for (let it = 0; it < 100; it++) {
    let ga = 0, gb = 0, haa = 1e-9, hab = 0, hbb = 1e-9;
    for (let i = 0; i < scores.length; i++) {
      const p = sigmoid(a * scores[i] + b), r = p - y[i], w = Math.max(1e-9, p * (1 - p));
      ga += r * scores[i]; gb += r; haa += w * scores[i] * scores[i]; hab += w * scores[i]; hbb += w;
    }
    const det = haa * hbb - hab * hab;
    const da = Math.abs(det) > 1e-12 ? (hbb * ga - hab * gb) / det : ga;
    const db = Math.abs(det) > 1e-12 ? (haa * gb - hab * ga) / det : gb;
    // Backtracking: halve the step until the loss goes down.
    let step = 1, next = loss(a - da, b - db);
    while (next > cur && step > 1e-6) { step /= 2; next = loss(a - step * da, b - step * db); }
    if (next > cur) break;
    a -= step * da; b -= step * db;
    if (cur - next < 1e-10) { cur = next; break; }
    cur = next;
  }
  return { a, b };
}
export const calibrated = (raw: number, c: { a: number; b: number }) => sigmoid(c.a * raw + c.b);

/** Area under the ROC curve (ties count half). 0.5 = no better than chance. */
export function auc(p: number[], y: number[]): number {
  const idx = p.map((v, i) => i).sort((a, b) => p[a] - p[b]);
  let sumPos = 0, pos = 0;
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j < idx.length && p[idx[j]] === p[idx[i]]) j++;
    const avg = (i + j + 1) / 2; // ranks i+1..j
    for (let k = i; k < j; k++) if (y[idx[k]]) { sumPos += avg; pos++; }
    i = j;
  }
  const neg = idx.length - pos;
  return pos && neg ? (sumPos - (pos * (pos + 1)) / 2) / (pos * neg) : 0.5;
}

export const logLoss = (p: number[], y: number[]) => -p.reduce((a, v, i) => a + (y[i] ? Math.log(Math.max(1e-12, v)) : Math.log(Math.max(1e-12, 1 - v))), 0) / Math.max(1, p.length);
export const brier = (p: number[], y: number[]) => p.reduce((a, v, i) => a + (v - y[i]) ** 2, 0) / Math.max(1, p.length);

/** Actual rate in each tenth, highest predictions first. */
export function deciles(p: number[], y: number[]) {
  const idx = p.map((_, i) => i).sort((a, b) => p[b] - p[a]);
  const base = y.reduce((a, b) => a + b, 0) / Math.max(1, y.length);
  return Array.from({ length: 10 }, (_, d) => {
    const part = idx.slice(Math.floor((d * idx.length) / 10), Math.floor(((d + 1) * idx.length) / 10));
    const rate = part.length ? part.reduce((a, i) => a + y[i], 0) / part.length : 0;
    return { decile: d + 1, n: part.length, rate, lift: base ? rate / base : null };
  });
}

/** Predicted vs actual in ten probability bands. */
export function calibrationBins(p: number[], y: number[]) {
  const bins = Array.from({ length: 10 }, () => ({ n: 0, pred: 0, actual: 0 }));
  p.forEach((v, i) => { const b = bins[Math.min(9, Math.floor(v * 10))]; b.n++; b.pred += v; b.actual += y[i]; });
  return bins.map((b, i) => ({ from: i / 10, to: (i + 1) / 10, n: b.n, predicted: b.n ? b.pred / b.n : null, actual: b.n ? b.actual / b.n : null }));
}
