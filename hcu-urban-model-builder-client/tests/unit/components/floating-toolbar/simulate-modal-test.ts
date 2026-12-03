import { module, test } from 'qunit';
import config from 'hcu-urban-model-builder-client/config/environment';
import SimulateModal, {
  clampDeviationCount,
  groupScatterPoints,
  toPointData,
} from 'hcu-urban-model-builder-client/components/floating-toolbar/simulate-modal';

// Glimmer refuses components created outside the renderer, and rendering this
// one needs most of the app. The batch-field members only read plain fields,
// so they are called with a minimal `this` instead.
type BatchFieldState = {
  deviationCount?: number;
  storedBatchDatasets?: unknown[];
};

const callGetter = (name: string, self: BatchFieldState) =>
  Object.getOwnPropertyDescriptor(SimulateModal.prototype, name)!.get!.call(
    self,
  );

const callAction = (name: string, self: BatchFieldState, event: unknown) => {
  const descriptor = Object.getOwnPropertyDescriptor(
    SimulateModal.prototype,
    name,
  )!;
  // `@action` either leaves the method in place or wraps it in a binding getter.
  const method = (descriptor.value ?? descriptor.get!.call(self)) as (
    event: unknown,
  ) => void;
  method.call(self, event);
};

module('Unit | Component | floating-toolbar/simulate-modal', function () {
  test('the batch ceiling of 5 runs comes from the configuration', function (assert) {
    assert.strictEqual(config.APP.MAX_SIMULATION_BATCH_RUNS, 5);
    assert.strictEqual(
      callGetter('maxDeviationCount', {}),
      5,
      'max of the batch field',
    );
  });

  test('batch sizes are limited to 1 to 5 runs', function (assert) {
    assert.strictEqual(clampDeviationCount(3), 3);
    assert.strictEqual(clampDeviationCount(6), 5);
    assert.strictEqual(
      clampDeviationCount('50'),
      5,
      'a value from an earlier ceiling',
    );
    assert.strictEqual(clampDeviationCount('2.7'), 2);
    assert.strictEqual(clampDeviationCount(0), 1);
    assert.strictEqual(clampDeviationCount(''), 1);
    assert.strictEqual(clampDeviationCount('abc'), 1);
  });

  test('the batch field limits typed values', function (assert) {
    const state: BatchFieldState = { deviationCount: 1 };

    callAction('updateDeviationCount', state, { target: { value: '9' } });

    assert.strictEqual(state.deviationCount, 5);
  });

  test('a stored result with the maximum number of runs cannot grow', function (assert) {
    const isFull = (runs: number) =>
      callGetter('isStoredBatchFull', {
        storedBatchDatasets: new Array(runs).fill({}),
      });

    assert.false(isFull(4));
    assert.true(isFull(5));
    assert.true(isFull(15), 'results saved under the old ceiling');
  });

  test('agent locations ({x, y} objects) are read as scatter points', function (assert) {
    assert.deepEqual(
      toPointData([
        { x: 10.02, y: 53.56 },
        { x: 9.95, y: 53.55 },
      ]),
      [
        { id: '1', value: [10.02, 53.56] },
        { id: '2', value: [9.95, 53.55] },
      ],
    );
    assert.deepEqual(
      toPointData([
        [1, 2],
        [3, 4],
      ]),
      [
        { id: '1', value: [1, 2] },
        { id: '2', value: [3, 4] },
      ],
      '[x, y] pairs',
    );
    assert.deepEqual(
      toPointData({ a: [1, 2], b: { x: 3, y: 4 } }),
      [
        { id: 'a', value: [1, 2] },
        { id: 'b', value: [3, 4] },
      ],
      'keyed points',
    );
    assert.deepEqual(
      toPointData({ x: 1, y: 2 }),
      [{ id: '1', value: [1, 2] }],
      'a single location',
    );
    assert.strictEqual(toPointData([1, 2, 3]), null, 'plain numbers');
    assert.strictEqual(toPointData([{ x: 1 }]), null, 'incomplete points');
    assert.strictEqual(toPointData([]), null, 'no points');
    assert.strictEqual(toPointData({ a: 1 }), null, 'keyed numbers');
  });

  test('points at the same position are grouped', function (assert) {
    assert.deepEqual(
      groupScatterPoints([
        { id: '1', value: [10.0199, 53.5572] },
        { id: '2', value: [9.9549, 53.5495] },
        { id: '3', value: [10.0199 + 1e-13, 53.5572] },
        { id: '4', value: null },
      ]),
      [
        { ids: ['1', '3'], value: [10.0199, 53.5572] },
        { ids: ['2'], value: [9.9549, 53.5495] },
      ],
    );
  });
});
