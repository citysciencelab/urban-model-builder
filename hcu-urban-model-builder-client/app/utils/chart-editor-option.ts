import * as echarts from 'echarts';

// One simulation run as a time series per output variable.
export type RunDataset = {
  times: number[];
  series: { name: string; data: number[]; color?: string }[];
};

// Where a variable's values come from within one result: its batch median,
// the spread band, or a single run ("run-<index>").
export type ChartSource = { id: string; label: string };

// One result's share of a chart editor chart.
export type ChartEntry = {
  // Prefixes every legend entry of this result.
  label: string;
  runs: RunDataset[];
  sources: ChartSource[];
  selectedSourceIds: string[];
  variables: { name: string; color: string }[];
};

export type ChartLineMode = 'line' | 'bar';

// Dash patterns telling a variable's individual runs apart when they're drawn
// alongside its median or each other.
const RUN_DASHES = [
  [6, 3],
  [2, 3],
  [10, 3, 2, 3],
  [4, 6],
  [1, 2],
];

export function quantile(values: number[], percentile: number) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * percentile;
  const lowerIndex = Math.floor(position);
  const fraction = position - lowerIndex;
  const lower = sorted[lowerIndex]!;
  const upper = sorted[lowerIndex + 1] ?? lower;
  return lower + (upper - lower) * fraction;
}

// The values every run has for one variable at one time step.
export function runValuesAt(
  runs: RunDataset[],
  variableName: string,
  timeIndex: number,
) {
  return runs
    .map(
      (run) =>
        run.series.find((series) => series.name === variableName)?.data[
          timeIndex
        ],
    )
    .filter((value): value is number => typeof value === 'number');
}

// Builds a chart from chart editor entries: for every variable one line per
// chosen median/run, and a band for the spread.
export function buildChartEditorOption(
  entries: ChartEntry[],
  chartMode: ChartLineMode,
) {
  const bands: object[] = [];
  const lines: object[] = [];
  const legendNames: string[] = [];
  // Results can cover different time ranges; use the longest axis so no
  // series gets cut off.
  let times: number[] = [];

  for (const entry of entries) {
    const firstRun = entry.runs[0];
    if (!firstRun || !entry.selectedSourceIds.length) continue;
    if (firstRun.times.length > times.length) times = firstRun.times;
    const hasSourceChoice = entry.sources.length > 1;
    const lineSourceCount = entry.selectedSourceIds.filter(
      (id) => id !== 'tunnel',
    ).length;

    for (const variable of entry.variables) {
      const baseSeries = firstRun.series.find(
        (series) => series.name === variable.name,
      );
      if (!baseSeries) continue;
      const color = variable.color;
      const valuesAt = (timeIndex: number) =>
        runValuesAt(entry.runs, variable.name, timeIndex);

      for (const sourceId of entry.selectedSourceIds) {
        const source = entry.sources.find(
          (candidate) => candidate.id === sourceId,
        );
        if (!source) continue;
        const name = hasSourceChoice
          ? `${entry.label} · ${variable.name} · ${source.label}`
          : `${entry.label} · ${variable.name}`;

        if (sourceId === 'tunnel') {
          // A band only reads as such on a line chart.
          if (chartMode !== 'line') continue;
          const lower = baseSeries.data.map((_, timeIndex) =>
            quantile(valuesAt(timeIndex), 0.1),
          );
          const upper = baseSeries.data.map((_, timeIndex) =>
            quantile(valuesAt(timeIndex), 0.9),
          );
          const stack = `chart-editor-tunnel-${bands.length}`;
          bands.push(
            {
              name: `${name}-base`,
              type: 'line',
              stack,
              stackStrategy: 'all',
              data: lower,
              symbol: 'none',
              lineStyle: { opacity: 0 },
              areaStyle: { opacity: 0 },
              tooltip: { show: false },
              silent: true,
            },
            {
              name,
              type: 'line',
              stack,
              stackStrategy: 'all',
              data: upper.map((value, timeIndex) => value - lower[timeIndex]!),
              symbol: 'none',
              lineStyle: { opacity: 0 },
              areaStyle: { color, opacity: 0.18 },
              itemStyle: { color },
              tooltip: { show: false },
              silent: true,
            },
          );
          legendNames.push(name);
          continue;
        }

        const isMedian = sourceId === 'median';
        const runIndex = isMedian ? -1 : Number(sourceId.slice('run-'.length));
        const data = isMedian
          ? baseSeries.data.map((_, timeIndex) =>
              quantile(valuesAt(timeIndex), 0.5),
            )
          : entry.runs[runIndex]?.series.find(
              (series) => series.name === variable.name,
            )?.data;
        if (!data) continue;
        // With several lines for one variable the median stays solid and
        // each run gets its own dash pattern.
        const isDashed = lineSourceCount > 1 && !isMedian;
        lines.push({
          name,
          type: chartMode,
          data,
          symbol: 'none',
          lineStyle: {
            color,
            width: isMedian ? 2.5 : 1.5,
            type: isDashed ? RUN_DASHES[runIndex % RUN_DASHES.length] : 'solid',
          },
          itemStyle: { color },
        });
        legendNames.push(name);
      }
    }
  }

  return {
    legend: { type: 'scroll', data: legendNames, top: 10 },
    xAxis: { data: times },
    yAxis: {} as { scale?: boolean },
    tooltip: { trigger: 'axis' },
    animation: false,
    series: [...bands, ...lines],
  };
}

// A drawn line of a time-series chart, as a pie chart reads it.
export type PieLine = { name: string; color?: string; data: unknown[] };

export type PieSlice = { name: string; value: number; color?: string };

type SeriesOption = {
  name?: unknown;
  type?: unknown;
  silent?: unknown;
  data?: unknown;
  color?: unknown;
  itemStyle?: { color?: unknown };
  lineStyle?: { color?: unknown };
};

// The lines and bars a time-series chart option draws, without the invisible
// helper series that make up spread bands (those are silent).
export function pieLinesFromOption(
  option: { series?: unknown },
  resolveColor?: (seriesIndex: number) => string | undefined,
): PieLine[] {
  const series = (
    Array.isArray(option.series) ? option.series : []
  ) as SeriesOption[];
  return series.flatMap((candidate, seriesIndex) => {
    if (candidate.silent || !Array.isArray(candidate.data)) return [];
    if (candidate.type !== 'line' && candidate.type !== 'bar') return [];
    if (typeof candidate.name !== 'string' || !candidate.name) return [];
    const ownColor = [
      candidate.itemStyle?.color,
      candidate.lineStyle?.color,
      candidate.color,
    ].find((color): color is string => typeof color === 'string');
    return [
      {
        name: candidate.name,
        color: ownColor ?? resolveColor?.(seriesIndex),
        data: candidate.data,
      },
    ];
  });
}

// A data point's own value: stacked bars keep theirs as `rawValue`.
function pointValue(point: unknown): number | undefined {
  if (typeof point === 'number') return point;
  if (point && typeof point === 'object') {
    const { rawValue, value } = point as {
      rawValue?: unknown;
      value?: unknown;
    };
    if (typeof rawValue === 'number') return rawValue;
    if (typeof value === 'number') return value;
  }
  return undefined;
}

// Every line's value at one time step as a slice of the whole. Shares of a
// whole can't be negative, so lines at or below zero there are left out and
// counted in `omitted`.
export function pieSlicesAt(lines: PieLine[], timeIndex: number) {
  const slices: PieSlice[] = [];
  let omitted = 0;
  for (const line of lines) {
    const value = pointValue(line.data[timeIndex]);
    if (value === undefined || !Number.isFinite(value)) continue;
    if (value <= 0) {
      omitted++;
      continue;
    }
    slices.push({ name: line.name, value, color: line.color });
  }
  return { slices, omitted };
}

// The longest line's number of time steps.
export function pieStepCount(lines: PieLine[]) {
  return Math.max(0, ...lines.map((line) => line.data.length));
}

// "small" fits the popover (no legend or labels), "card" a results card (a
// legend, no labels), "full" the full-size view.
export type PieSize = 'small' | 'card' | 'full';

const PIE_LAYOUT: Record<
  PieSize,
  { radius: string; centerY: string; legend: boolean; labels: boolean }
> = {
  small: { radius: '82%', centerY: '50%', legend: false, labels: false },
  card: { radius: '64%', centerY: '58%', legend: true, labels: false },
  full: { radius: '62%', centerY: '56%', legend: true, labels: true },
};

export function buildPieOption(slices: PieSlice[], size: PieSize = 'full') {
  const layout = PIE_LAYOUT[size];
  const formatValue = (value: number) =>
    Number.isInteger(value) ? String(value) : value.toFixed(2);
  return {
    tooltip: {
      trigger: 'item',
      confine: true,
      formatter: (params: {
        marker: string;
        name: string;
        value: number;
        percent: number;
      }) =>
        `${params.marker}${echarts.format.encodeHTML(params.name)}: ${formatValue(
          params.value,
        )} (${params.percent.toFixed(1)} %)`,
    },
    ...(layout.legend ? { legend: { type: 'scroll', top: 10 } } : {}),
    animation: size === 'full',
    series: [
      {
        type: 'pie',
        radius: layout.radius,
        center: ['50%', layout.centerY],
        avoidLabelOverlap: true,
        label: layout.labels
          ? { show: true, formatter: '{b}\n{d} %' }
          : { show: false },
        labelLine: { show: layout.labels },
        data: slices.map((slice) => ({
          name: slice.name,
          value: slice.value,
          ...(slice.color ? { itemStyle: { color: slice.color } } : {}),
        })),
      },
    ],
  };
}
