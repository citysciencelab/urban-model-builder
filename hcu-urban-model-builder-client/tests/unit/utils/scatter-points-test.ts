import { module, test } from 'qunit';
import {
  agentGroup,
  buildScatterView,
  TRACK_COLORS,
  withAgentIdentity,
  type ScatterDataset,
} from 'hcu-urban-model-builder-client/utils/scatter-points';

const POPULATION = 'pop';
const names = ['Ada', '', 'Cleo'];

// Three agents moving one unit to the right per step, plus a fixed station.
const step = (t: number): ScatterDataset[] => [
  {
    type: 'scatter',
    name: 'Positionen',
    label: 'Positionen',
    data: withAgentIdentity(
      [0, 1, 2].map((agent) => ({
        id: String(agent + 1),
        value: [t, agent] as [number, number],
      })),
      POPULATION,
      names,
    ),
  },
  {
    type: 'scatter',
    name: 'Station',
    label: 'Station',
    data: [{ id: 'A', value: [9, 9] }],
  },
];
const steps = [step(0), step(1), step(2)];
const groups = [agentGroup(POPULATION, 'Flotte', 3, names)];

module('Unit | Utility | scatter-points', function () {
  test('points in agent order are labelled and keyed by agent', function (assert) {
    const [first, second] = steps[0]![0]!.data;
    assert.deepEqual(first, { id: 'Ada', value: [0, 0], agent: 'pop#1' });
    assert.strictEqual(second!.id, '2', 'unnamed agents keep their number');
    assert.deepEqual(
      groups[0]!.agents.map((agent) => agent.key),
      ['pop#1', 'pop#2', 'pop#3'],
    );
  });

  test('without tracked agents the step is shown unchanged', function (assert) {
    const view = buildScatterView(steps, 1, [], groups, {
      onlyTracked: false,
      trails: true,
    });
    assert.deepEqual(view.agents, []);
    assert.false(view.faded);
    assert.strictEqual(view.series[0]!.data.length, 3);
  });

  test('tracked agents get a colour, a position and a trail', function (assert) {
    const view = buildScatterView(steps, 2, ['pop#3', 'pop#1'], groups, {
      onlyTracked: false,
      trails: true,
    });
    assert.deepEqual(
      view.agents.map(({ label, color, position, trail }) => ({
        label,
        color,
        position,
        trail,
      })),
      [
        {
          label: 'Cleo',
          color: TRACK_COLORS[0],
          position: [2, 2],
          trail: [
            [0, 2],
            [1, 2],
            [2, 2],
          ],
        },
        {
          label: 'Ada',
          color: TRACK_COLORS[1],
          position: [2, 0],
          trail: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
        },
      ],
    );
    assert.deepEqual(
      view.series[0]!.data.map((point) => point.agent),
      ['pop#2'],
      'tracked agents leave their series',
    );
    assert.true(view.faded, 'untracked agents fade');
  });

  test('only tracked agents are shown when filtering', function (assert) {
    const view = buildScatterView(steps, 1, ['pop#2'], groups, {
      onlyTracked: true,
      trails: false,
    });
    assert.deepEqual(view.series[0]!.data, [], 'other agents are hidden');
    assert.strictEqual(view.series[1]!.data.length, 1, 'stations stay');
    assert.strictEqual(view.agents[0]!.label, '#2');
    assert.deepEqual(view.agents[0]!.trail, [], 'trails can be switched off');
    assert.false(view.faded);
  });

  test('agents missing from the result are skipped', function (assert) {
    const view = buildScatterView(steps, 0, ['other#1'], groups, {
      onlyTracked: true,
      trails: true,
    });
    assert.deepEqual(view.agents, []);
  });
});
