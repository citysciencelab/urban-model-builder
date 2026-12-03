/**
 * Scatter tab data: points per output and time step, which agent each point
 * belongs to, and the view that highlights tracked agents with their trails.
 * Shared by the scatter chart and the map.
 */

export type ScatterPoint = {
  // Label of the point: the agent's name or number, or a feature key.
  id: string;
  value: [number, number] | null;
  // Agent the point belongs to (see agentKey), if the output's points are a
  // population's agents in index order.
  agent?: string;
};

export type ScatterDataset = {
  type: string;
  name: string;
  label: string;
  data: ScatterPoint[];
  itemStyle?: { color?: string };
};

export type AgentInfo = {
  key: string;
  // 1-based, the agent's `Index()`.
  number: number;
  // Empty for an unnamed agent.
  name: string;
};

export type AgentGroup = {
  populationId: string;
  populationName: string;
  agents: AgentInfo[];
};

export type TrackedAgent = {
  key: string;
  label: string;
  color: string;
  // Output whose points place the agent.
  seriesName: string;
  // Position at the shown step; null when the agent has none there.
  position: [number, number] | null;
  // Positions from the first to the shown step.
  trail: [number, number][];
};

export type ScatterView = {
  // Points of the shown step without the tracked agents, which `agents` holds.
  series: ScatterDataset[];
  agents: TrackedAgent[];
  // Untracked agents are drawn faded while others are tracked.
  faded: boolean;
};

export type ScatterViewOptions = {
  // Hide untracked agents (points without an agent, e.g. stations, stay).
  onlyTracked: boolean;
  trails: boolean;
};

// Colours of tracked agents, apart from the default series blue.
export const TRACK_COLORS = [
  '#ee6666',
  '#fac858',
  '#91cc75',
  '#9a60b4',
  '#fc8452',
  '#3ba272',
  '#ea7ccc',
  '#73c0de',
];

/** Whether a point is a WGS 84 longitude/latitude pair. */
export const isGeographic = ([x, y]: [number, number]) =>
  Math.abs(x) <= 180 && Math.abs(y) <= 90;

export const agentKey = (populationId: string, number: number) =>
  `${populationId}#${number}`;

export const agentLabel = (agent: Pick<AgentInfo, 'name' | 'number'>) =>
  agent.name || `#${agent.number}`;

// A point is an [x, y] pair, or an {x, y} object - agent locations (e.g.
// `[Population].FindAll().Map(x.Location())`) serialize as the latter.
const toPointPair = (value: unknown): [number, number] | null => {
  if (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number'
  ) {
    return [value[0], value[1]];
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const { x, y } = value as { x?: unknown; y?: unknown };
    if (typeof x === 'number' && typeof y === 'number') return [x, y];
  }
  return null;
};

/**
 * Reads one time step of a node's value as scatter points: a list of [x, y]
 * pairs or {x, y} objects, or a keyed map of them (OGC coordinates with a
 * data key field). Anything else returns null.
 */
export function toPointData(value: unknown): ScatterPoint[] | null {
  // A single location, e.g. one agent's `Location()`.
  const single = Array.isArray(value) ? null : toPointPair(value);
  if (single) return [{ id: '1', value: single }];
  const entries: [string, unknown][] = Array.isArray(value)
    ? value.map((point, index) => [String(index + 1), point])
    : value && typeof value === 'object'
      ? Object.entries(value)
      : [];
  if (entries.length === 0) return null;
  const points: ScatterPoint[] = [];
  for (const [id, point] of entries) {
    const pair = toPointPair(point);
    if (!pair) return null;
    points.push({ id, value: pair });
  }
  return points;
}

/**
 * Marks points listed in agent order (point i = agent i + 1, as
 * `FindAll()` returns them) with their agent and labels them by name.
 */
export function withAgentIdentity(
  points: ScatterPoint[],
  populationId: string,
  names: string[],
): ScatterPoint[] {
  return points.map((point, index) => ({
    ...point,
    id: names[index] || String(index + 1),
    agent: agentKey(populationId, index + 1),
  }));
}

/** The agents of a population with `count` agents, named where given. */
export function agentGroup(
  populationId: string,
  populationName: string,
  count: number,
  names: string[],
): AgentGroup {
  return {
    populationId,
    populationName,
    agents: Array.from({ length: count }, (_, index) => ({
      key: agentKey(populationId, index + 1),
      number: index + 1,
      name: names[index] ?? '',
    })),
  };
}

export type GroupedScatterPoint = {
  ids: string[];
  value: [number, number];
};

/**
 * Merges points at the same position (e.g. agents waiting at one station)
 * into one point listing all their ids, so overlapping points can be drawn
 * by count instead of hiding each other. Points without a value are dropped.
 */
export function groupScatterPoints(
  points: ScatterPoint[],
): GroupedScatterPoint[] {
  const groups = new Map<string, GroupedScatterPoint>();
  for (const point of points) {
    if (!point.value) continue;
    const [x, y] = point.value;
    // Ten significant digits absorb float noise from agent movement.
    const key = `${x.toPrecision(10)}|${y.toPrecision(10)}`;
    const group = groups.get(key);
    if (group) {
      group.ids.push(point.id);
    } else {
      groups.set(key, { ids: [point.id], value: [x, y] });
    }
  }
  return [...groups.values()];
}

// The point of `key` in a series: agents are listed in index order, so the
// agent's position in the list is tried first.
function findAgentPoint(dataset: ScatterDataset | undefined, key: string) {
  if (!dataset) return undefined;
  const number = Number(key.slice(key.lastIndexOf('#') + 1));
  const candidate = dataset.data[number - 1];
  return candidate?.agent === key
    ? candidate
    : dataset.data.find((point) => point.agent === key);
}

/**
 * One time step of a scatter result with the tracked agents taken out of
 * their series: each tracked agent gets a colour, its position at `index`
 * and, with `trails`, its positions from the first step up to `index`.
 */
export function buildScatterView(
  steps: ScatterDataset[][],
  index: number,
  tracked: string[],
  groups: AgentGroup[],
  options: ScatterViewOptions,
): ScatterView {
  const current = steps[index] ?? [];
  const trackedSet = new Set(tracked);
  const hideUntracked = options.onlyTracked && tracked.length > 0;
  const labels = new Map(
    groups.flatMap((group) =>
      group.agents.map((agent) => [agent.key, agentLabel(agent)] as const),
    ),
  );

  const series = current.map((dataset) => ({
    ...dataset,
    data: dataset.data.filter(
      (point) =>
        !point.agent || (!hideUntracked && !trackedSet.has(point.agent)),
    ),
  }));

  const agents: TrackedAgent[] = [];
  tracked.forEach((key, trackIndex) => {
    // The first output that places the agent at this step (state outputs
    // list agents outside the state without a position).
    const dataset =
      current.find((candidate) => findAgentPoint(candidate, key)?.value) ??
      current.find((candidate) => findAgentPoint(candidate, key));
    if (!dataset) return;
    const point = findAgentPoint(dataset, key)!;
    const trail: [number, number][] = [];
    if (options.trails) {
      for (let step = 0; step <= index; step++) {
        const value = findAgentPoint(
          steps[step]?.find((candidate) => candidate.name === dataset.name),
          key,
        )?.value;
        if (value) trail.push(value);
      }
    }
    agents.push({
      key,
      label: labels.get(key) ?? point.id,
      color: TRACK_COLORS[trackIndex % TRACK_COLORS.length]!,
      seriesName: dataset.name,
      position: point.value,
      trail,
    });
  });

  return {
    series,
    agents,
    faded: tracked.length > 0 && !hideUntracked,
  };
}
