/** Server-side ECharts option builders. Plain data only — no functions — so they cross the RSC boundary. */

export const PALETTE = ["#12B76A", "#0E9384", "#2ED3B7", "#3B9EEB", "#8ACB1F", "#F3B547", "#0B2A1F", "#F0705A", "#8A958F"];

const AXIS = { axisLine: { lineStyle: { color: "#E4E8E2" } }, axisLabel: { color: "#66736C", fontSize: 11 }, splitLine: { lineStyle: { color: "#EEF1EC" } } };

export function lineOption(dates: string[], series: { name: string; data: (number | null)[]; axis?: 0 | 1; type?: "line" | "bar"; color?: string }[], yNames: [string, string?] = [""]) {
  return {
    color: PALETTE,
    tooltip: { trigger: "axis" },
    legend: { top: 0, textStyle: { color: "#66736C" } },
    grid: { left: 8, right: 8, top: 36, bottom: 8, containLabel: true },
    xAxis: { type: "category", data: dates.map((d) => d.slice(5)), ...AXIS, splitLine: { show: false } },
    yAxis: [
      { type: "value", name: yNames[0], ...AXIS },
      ...(yNames[1] !== undefined ? [{ type: "value", name: yNames[1], ...AXIS, splitLine: { show: false } }] : []),
    ],
    series: series.map((s) => ({
      name: s.name, type: s.type ?? "line", data: s.data.map((v) => (v == null ? null : Math.round(v * 100) / 100)),
      yAxisIndex: s.axis ?? 0, smooth: true, showSymbol: false, ...(s.color ? { itemStyle: { color: s.color } } : {}),
      ...(s.type === "bar" ? { barMaxWidth: 18, itemStyle: { color: s.color, borderRadius: [3, 3, 0, 0] } } : { areaStyle: s.axis ? undefined : { opacity: 0.08 } }),
    })),
  };
}

export function donutOption(items: { name: string; value: number; color?: string }[]) {
  return {
    tooltip: { trigger: "item", valueFormatter: undefined },
    legend: { bottom: 0, textStyle: { color: "#66736C" } },
    series: [{
      type: "pie", radius: ["48%", "70%"], center: ["50%", "40%"], itemStyle: { borderColor: "#fff", borderWidth: 2 }, avoidLabelOverlap: true, label: { show: false },
      data: items.map((i, k) => ({ name: i.name, value: Math.round(i.value * 100) / 100, itemStyle: { color: i.color ?? PALETTE[k % PALETTE.length] } })),
    }],
  };
}

export function barOption(labels: string[], series: { name: string; data: (number | null)[]; color?: string }[], horizontal = false) {
  const cat = { type: "category", data: labels, ...AXIS, splitLine: { show: false } };
  const val = { type: "value", ...AXIS };
  return {
    color: PALETTE,
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    legend: series.length > 1 ? { top: 0, textStyle: { color: "#66736C" } } : undefined,
    grid: { left: 8, right: 16, top: series.length > 1 ? 32 : 12, bottom: 8, containLabel: true },
    xAxis: horizontal ? val : cat,
    yAxis: horizontal ? { ...cat, inverse: true } : val,
    series: series.map((s) => ({ name: s.name, type: "bar", data: s.data.map((v) => (v == null ? null : Math.round(v * 100) / 100)), barMaxWidth: 22, itemStyle: { color: s.color, borderRadius: 3 } })),
  };
}

export function heatOption(xs: string[], ys: string[], cells: [number, number, number][], name: string) {
  const max = Math.max(1, ...cells.map((c) => c[2]));
  return {
    tooltip: { position: "top" },
    grid: { left: 8, right: 8, top: 8, bottom: 48, containLabel: true },
    xAxis: { type: "category", data: xs, ...AXIS, splitArea: { show: true } },
    yAxis: { type: "category", data: ys, ...AXIS, splitArea: { show: true } },
    visualMap: { min: 0, max, calculable: true, orient: "horizontal", left: "center", bottom: 0, inRange: { color: ["#EAF6EE", "#12B76A", "#0B2A1F"] }, textStyle: { color: "#66736C" } },
    series: [{ name, type: "heatmap", data: cells.map(([x, y, v]) => [x, y, Math.round(v * 100) / 100]), label: { show: true, fontSize: 10 } }],
  };
}

/** Spend stacked by platform (bars) with conversions as a dark line on a second axis — the Overview trend. Legend is drawn in HTML. */
export function stackedTrendOption(labels: string[], stacks: { name: string; color: string; data: number[] }[], line?: { name: string; data: number[] }) {
  return {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    grid: { left: 4, right: 4, top: 12, bottom: 4, containLabel: true },
    xAxis: { type: "category", data: labels, ...AXIS, axisTick: { show: false }, splitLine: { show: false } },
    yAxis: [
      { type: "value", ...AXIS, axisLabel: { show: false }, axisLine: { show: false } },
      { type: "value", ...AXIS, axisLabel: { show: false }, axisLine: { show: false }, splitLine: { show: false } },
    ],
    series: [
      ...stacks.map((s, i) => ({
        name: s.name, type: "bar", stack: "spend", barCategoryGap: "22%", data: s.data.map((v) => Math.round(v * 100) / 100),
        itemStyle: { color: s.color, borderRadius: i === stacks.length - 1 ? [3, 3, 0, 0] : 0 },
      })),
      ...(line ? [{ name: line.name, type: "line", yAxisIndex: 1, smooth: 0.5, showSymbol: false, data: line.data, lineStyle: { color: "#10201A", width: 2.5 }, itemStyle: { color: "#10201A" }, z: 5 }] : []),
    ],
  };
}

/** A donut with its total written in the middle; the legend is an HTML table under it. */
export function donutTotalOption(items: { name: string; value: number; color: string }[], total: string, label: string) {
  return {
    tooltip: { trigger: "item" },
    title: { text: total, subtext: label, left: "center", top: "38%", textStyle: { fontSize: 22, fontWeight: 600, color: "#10201A" }, subtextStyle: { fontSize: 11, color: "#66736C" }, itemGap: 4 },
    series: [{
      type: "pie", radius: ["64%", "92%"], center: ["50%", "50%"], startAngle: 90, label: { show: false }, itemStyle: { borderColor: "#fff", borderWidth: 0 },
      data: items.map((i) => ({ name: i.name, value: Math.round(i.value * 100) / 100, itemStyle: { color: i.color } })),
    }],
  };
}

/**
 * "Where your money goes": one bubble per campaign — spend across, cost per
 * result down (cheaper is higher), size by results, colour by platform. The
 * dashed line is the average cost; the right half is shaded green above it
 * ("scale") and red below it ("fix or cut").
 */
export function moneyMapOption(points: { name: string; spend: number; cost: number; results: number; color: string; label: boolean }[], avg: number, splitX: number, unit: string) {
  const maxR = Math.max(1, ...points.map((p) => p.results));
  // Very costly outliers sit on the bottom edge instead of squashing everyone else.
  const capCost = avg * 3;
  const minSpend = Math.max(1, Math.min(...points.map((p) => p.spend)) * 0.7);
  const maxSpend = Math.max(1, ...points.map((p) => p.spend)) * 1.4;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    tooltip: { trigger: "item" },
    grid: { left: 28, right: 12, top: 10, bottom: 26 },
    xAxis: { type: "log", min: Math.round(minSpend), max: Math.round(maxSpend), name: "more spend →", nameLocation: "end", nameGap: -70, nameTextStyle: { color: "#9AA49E", fontSize: 11, verticalAlign: "top", padding: [24, 0, 0, 0] }, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: false }, axisLine: { lineStyle: { color: "#E4E8E2" } } },
    yAxis: { type: "value", inverse: true, min: 0, max: r2(capCost * 1.04), name: "↑ cheaper", nameLocation: "start", nameRotate: 90, nameGap: 8, nameTextStyle: { color: "#9AA49E", fontSize: 11 }, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: false }, axisLine: { lineStyle: { color: "#E4E8E2" } } },
    series: [{
      type: "scatter",
      labelLayout: { hideOverlap: true },
      data: points.map((p) => ({
        name: p.name, value: [Math.round(p.spend), r2(Math.min(p.cost, capCost)), p.results],
        symbolSize: Math.round(10 + 30 * Math.sqrt(p.results / maxR)),
        itemStyle: { color: p.color, opacity: p.cost > capCost ? 0.45 : 0.9, borderColor: "#fff", borderWidth: 1.5 },
        label: { show: p.label, formatter: "{b}", position: "top", distance: 6, color: "#10201A", fontSize: 11.5, fontWeight: 600, backgroundColor: "rgba(255,255,255,.85)", padding: [2, 5], borderRadius: 6 },
      })),
      markLine: { silent: true, symbol: "none", lineStyle: { color: "#9AA49E", type: "dashed", width: 1 }, label: { formatter: `average ${Math.round(avg).toLocaleString("en-US")} ${unit}`, position: "insideStartBottom", color: "#66736C", fontSize: 11 }, data: [{ yAxis: r2(avg) }] },
      markArea: {
        silent: true,
        data: [
          [{ xAxis: Math.round(splitX), yAxis: 0, itemStyle: { color: "rgba(18,183,106,.09)" }, label: { show: true, position: "insideTopRight", formatter: "SCALE · cheap results, big budget", color: "#0E8A50", fontSize: 11, fontWeight: 700 } }, { xAxis: Math.round(maxSpend), yAxis: r2(avg) }],
          [{ xAxis: Math.round(splitX), yAxis: r2(avg), itemStyle: { color: "rgba(240,112,90,.10)" }, label: { show: true, position: "insideTopRight", formatter: "FIX OR CUT · costly results, big budget", color: "#B4432F", fontSize: 11, fontWeight: 700 } }, { xAxis: Math.round(maxSpend), yAxis: r2(capCost * 1.04) }],
        ],
      },
    }],
  };
}

/** A campaign's days: spend bars, cost per result and CTR lines, and numbered markers on the days something was changed. */
export function dayByDayOption(labels: string[], spend: number[], cost: (number | null)[], ctr: (number | null)[], changes: { at: number; n: number }[], names: [string, string, string]) {
  const r2 = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);
  return {
    tooltip: { trigger: "axis" },
    grid: { left: 4, right: 4, top: 34, bottom: 4, containLabel: true },
    xAxis: { type: "category", data: labels, ...AXIS, axisTick: { show: false }, splitLine: { show: false } },
    yAxis: [
      { type: "value", ...AXIS, axisLabel: { show: false }, axisLine: { show: false } },
      { type: "value", ...AXIS, axisLabel: { show: false }, axisLine: { show: false }, splitLine: { show: false } },
      { type: "value", show: false },
    ],
    series: [
      { name: names[0], type: "bar", data: spend.map(r2), barCategoryGap: "28%", itemStyle: { color: "#7DD8A8", borderRadius: [3, 3, 0, 0] },
        markLine: changes.length ? { symbol: "none", silent: true, lineStyle: { color: "#10201A", type: "dashed", width: 1, opacity: .5 },
          label: { formatter: "{c}", show: true, position: "end", color: "#fff", backgroundColor: "#10201A", borderRadius: 10, padding: [4, 7], fontWeight: 700, fontSize: 11 },
          data: changes.map((c) => ({ xAxis: c.at, value: c.n, label: { formatter: String(c.n) } })) } : undefined },
      { name: names[1], type: "line", yAxisIndex: 1, smooth: true, showSymbol: false, data: cost.map(r2), lineStyle: { color: "#F3B547", width: 2.2 }, itemStyle: { color: "#F3B547" } },
      { name: names[2], type: "line", yAxisIndex: 2, smooth: true, showSymbol: false, data: ctr.map(r2), lineStyle: { color: "#3B9EEB", width: 2 }, itemStyle: { color: "#3B9EEB" } },
    ],
  };
}

/** One metric this period (green area) against the period before (grey dashed), day by day. */
export function compareOption(labels: string[], cur: (number | null)[], prev: (number | null)[], names: [string, string]) {
  const r2 = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);
  return {
    tooltip: { trigger: "axis" },
    grid: { left: 4, right: 4, top: 10, bottom: 4, containLabel: true },
    xAxis: { type: "category", data: labels, boundaryGap: false, ...AXIS, axisTick: { show: false }, splitLine: { show: false } },
    yAxis: { type: "value", scale: true, ...AXIS, axisLabel: { show: false }, axisLine: { show: false } },
    series: [
      { name: names[1], type: "line", smooth: true, showSymbol: false, data: prev.slice(0, labels.length).map(r2), lineStyle: { color: "#A9B4AE", type: "dashed", width: 1.6 }, itemStyle: { color: "#A9B4AE" } },
      { name: names[0], type: "line", smooth: true, showSymbol: false, data: cur.map(r2), lineStyle: { color: "#12B76A", width: 2.4 }, itemStyle: { color: "#12B76A" }, areaStyle: { color: "rgba(18,183,106,.12)" } },
    ],
  };
}
