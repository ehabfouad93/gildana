import { describe, expect, it } from "vitest";
import { auc, brier, calibrated, calibrationBins, contributions, deciles, logLoss, platt, predict, rawScore, sigmoid, train } from "@/modules/ml/gbm";

function rng(seed: number) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }

/** y depends on x0 > 0.5 and x1 (an interaction); x2 is noise. */
function data(n: number, seed: number, signal = true) {
  const r = rng(seed);
  const X: number[][] = [], y: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = [r(), r(), r()];
    const p = signal ? (x[0] > 0.5 ? 0.15 + 0.7 * x[1] : 0.05) : 0.3;
    X.push(x); y.push(r() < p ? 1 : 0);
  }
  return { X, y };
}

describe("gradient-boosted trees", () => {
  const tr = data(4000, 1), va = data(2000, 2);
  const { model, gain } = train(tr.X, tr.y, { trees: 60, depth: 3, lr: 0.15, minLeaf: 20 });
  const p = va.X.map((x) => predict(model, x));

  it("learns a real pattern", () => {
    expect(auc(p, va.y)).toBeGreaterThan(0.75);
    expect(gain[2]).toBeLessThan(gain[0]); // noise feature matters least
    expect(gain[2]).toBeLessThan(gain[1]);
  });
  it("finds nothing in noise", () => {
    const n1 = data(3000, 3, false), n2 = data(2000, 4, false);
    const m = train(n1.X, n1.y, { trees: 40, minLeaf: 50 }).model;
    expect(Math.abs(auc(n2.X.map((x) => predict(m, x)), n2.y) - 0.5)).toBeLessThan(0.06);
  });
  it("contributions add up to the log-odds exactly", () => {
    for (const x of va.X.slice(0, 20)) {
      const c = contributions(model, x);
      expect(c.bias + c.contrib.reduce((a, b) => a + b, 0)).toBeCloseTo(rawScore(model, x), 9);
    }
  });
  it("is deterministic and survives JSON", () => {
    const again = train(tr.X, tr.y, { trees: 60, depth: 3, lr: 0.15, minLeaf: 20 }).model;
    const copy = JSON.parse(JSON.stringify(model));
    expect(predict(again, va.X[0])).toBe(p[0]);
    expect(predict(copy, va.X[1])).toBe(p[1]);
  });
  it("Platt calibration fixes a mis-scaled score", () => {
    const raw = va.X.map((x) => rawScore(model, x) * 3); // over-confident on purpose
    const c = platt(raw, va.y);
    const cal = raw.map((s) => calibrated(s, c));
    expect(logLoss(cal, va.y)).toBeLessThan(logLoss(raw.map(sigmoid), va.y));
  });
});

describe("metrics", () => {
  it("AUC, log-loss, Brier", () => {
    expect(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1])).toBe(0.75);
    expect(auc([0.5, 0.5], [0, 1])).toBe(0.5);
    expect(brier([1, 0], [1, 0])).toBe(0);
    expect(logLoss([0.5], [1])).toBeCloseTo(Math.log(2));
  });
  it("deciles and calibration bins", () => {
    const p = Array.from({ length: 100 }, (_, i) => i / 100), y = p.map((v) => (v >= 0.9 ? 1 : 0));
    expect(deciles(p, y)[0]).toMatchObject({ decile: 1, rate: 1, lift: 10 });
    expect(calibrationBins(p, y)[9]).toMatchObject({ n: 10, actual: 1 });
  });
});
