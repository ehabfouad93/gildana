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
export function stackedTrendOption(labels: string[], stacks: { name: string; color: string; data: number[] }[], line: { name: string; data: number[] }) {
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
      { name: line.name, type: "line", yAxisIndex: 1, smooth: 0.5, showSymbol: false, data: line.data, lineStyle: { color: "#10201A", width: 2.5 }, itemStyle: { color: "#10201A" }, z: 5 },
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
