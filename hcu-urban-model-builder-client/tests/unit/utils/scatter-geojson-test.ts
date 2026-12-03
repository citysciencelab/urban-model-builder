import { module, test } from 'qunit';
import {
  hasGeographicPoints,
  scatterGeoJson,
} from 'hcu-urban-model-builder-client/utils/scatter-geojson';
import {
  agentGroup,
  withAgentIdentity,
  type ScatterDataset,
} from 'hcu-urban-model-builder-client/utils/scatter-points';

const names = ['Ada', ''];
const step = (t: number): ScatterDataset[] => [
  {
    type: 'scatter',
    name: 'Positionen',
    label: 'Positionen',
    data: withAgentIdentity(
      [
        { id: '1', value: [10 + t / 100, 53.5] },
        { id: '2', value: [9.9, 53.5 + t / 100] },
      ],
      'pop',
      names,
    ),
  },
  {
    type: 'scatter',
    name: 'Abstrakt',
    label: 'Abstrakt',
    data: [{ id: 'A', value: [500, 500] }],
  },
];
const steps = [step(0), step(1)];
const groups = [agentGroup('pop', 'Flotte', 2, names)];

module('Unit | Utility | scatter-geojson', function () {
  test('geographic points are detected', function (assert) {
    assert.true(hasGeographicPoints(steps));
    assert.false(hasGeographicPoints([[steps[0]![1]!]]), 'abstract only');
  });

  test('every step becomes points, every agent a trajectory', function (assert) {
    const geoJson = scatterGeoJson(steps, [0, 0.25], groups, 'Hours');
    const points = geoJson.features.filter(
      (feature) => feature.geometry.type === 'Point',
    );
    const lines = geoJson.features.filter(
      (feature) => feature.geometry.type === 'LineString',
    );

    assert.strictEqual(geoJson.type, 'FeatureCollection');
    assert.strictEqual(points.length, 4, 'abstract coordinates are left out');
    assert.deepEqual(points[0]!.properties, {
      kind: 'position',
      output: 'Positionen',
      step: 1,
      time: 0,
      timeUnits: 'Hours',
      id: 'Ada',
      population: 'Flotte',
      agent: 1,
      agentName: 'Ada',
    });
    assert.strictEqual(points[1]!.properties['agentName'], null, 'unnamed');
    assert.deepEqual(
      lines.map((line) => [
        line.properties['agent'],
        line.geometry.coordinates,
      ]),
      [
        [
          1,
          [
            [10, 53.5],
            [10.01, 53.5],
          ],
        ],
        [
          2,
          [
            [9.9, 53.5],
            [9.9, 53.51],
          ],
        ],
      ],
    );
    assert.deepEqual(lines[0]!.properties['times'], [0, 0.25]);
  });
});
