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
