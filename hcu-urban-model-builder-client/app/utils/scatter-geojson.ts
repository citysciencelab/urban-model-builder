import {
  isGeographic,
  type AgentGroup,
  type ScatterDataset,
} from 'hcu-urban-model-builder-client/utils/scatter-points';

type Position = [number, number];

export type ScatterGeoJsonFeature = {
  type: 'Feature';
  geometry:
    | { type: 'Point'; coordinates: Position }
    | { type: 'LineString'; coordinates: Position[] };
  properties: Record<string, string | number | number[] | null>;
};

export type ScatterGeoJson = {
  type: 'FeatureCollection';
  features: ScatterGeoJsonFeature[];
};

/** Whether any point of any step lies at a longitude/latitude. */
export function hasGeographicPoints(steps: ScatterDataset[][]) {
  return steps.some((step) =>
    step.some((dataset) =>
      dataset.data.some((point) => point.value && isGeographic(point.value)),
    ),
  );
}

/**
 * A scatter result as GeoJSON (RFC 7946, WGS 84 longitude/latitude): one
 * Point per output, time step and point, plus one LineString per agent
 * tracing its positions over the run. Points outside valid longitudes and
 * latitudes (models with abstract coordinates) are left out.
 */
export function scatterGeoJson(
  steps: ScatterDataset[][],
  times: number[],
  groups: AgentGroup[],
  timeUnits?: string | null,
): ScatterGeoJson {
  const agents = new Map(
    groups.flatMap((group) =>
      group.agents.map(
        (agent) =>
          [
            agent.key,
            {
              population: group.populationName,
              number: agent.number,
              name: agent.name || null,
            },
          ] as const,
      ),
    ),
  );
  const features: ScatterGeoJsonFeature[] = [];
  // Per output and agent: its positions and their times, in step order.
  const trajectories = new Map<
    string,
    { output: string; agent: string; coordinates: Position[]; times: number[] }
  >();

  steps.forEach((step, stepIndex) => {
    const time = times[stepIndex] ?? null;
    for (const dataset of step) {
      for (const point of dataset.data) {
        if (!point.value || !isGeographic(point.value)) continue;
        const agent = point.agent ? agents.get(point.agent) : undefined;
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: point.value },
          properties: {
            kind: 'position',
            output: dataset.name,
            step: stepIndex + 1,
            time,
            timeUnits: timeUnits ?? null,
            id: point.id,
            ...(agent
              ? {
                  population: agent.population,
                  agent: agent.number,
                  agentName: agent.name,
                }
              : {}),
          },
        });
        if (point.agent && agent) {
          const key = `${dataset.name}\u0000${point.agent}`;
          const trajectory = trajectories.get(key) ?? {
            output: dataset.name,
            agent: point.agent,
            coordinates: [],
            times: [],
          };
          trajectory.coordinates.push(point.value);
          if (time !== null) trajectory.times.push(time);
          trajectories.set(key, trajectory);
        }
      }
    }
  });

  for (const trajectory of trajectories.values()) {
    // A LineString needs two positions.
    if (trajectory.coordinates.length < 2) continue;
    const agent = agents.get(trajectory.agent)!;
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: trajectory.coordinates },
      properties: {
        kind: 'trajectory',
        output: trajectory.output,
        population: agent.population,
        agent: agent.number,
        agentName: agent.name,
        timeUnits: timeUnits ?? null,
        times: trajectory.times,
      },
    });
  }

  return { type: 'FeatureCollection', features };
}
