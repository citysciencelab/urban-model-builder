import { module, test } from 'qunit';
import {
  buildChartEditorOption,
  buildPieOption,
  pieLinesFromOption,
  pieSlicesAt,
  pieStepCount,
  type ChartEntry,
} from 'hcu-urban-model-builder-client/utils/chart-editor-option';

const run = (a: number[], b: number[]) => ({
  times: [0, 1, 2],
  series: [
    { name: 'A', data: a },
    { name: 'B', data: b },
  ],
});

const entry = (changes: Partial<ChartEntry> = {}): ChartEntry => ({
  label: 'Ergebnis',
  runs: [run([1, 2, 3], [4, 5, 6])],
  sources: [{ id: 'run-0', label: 'Simulation 1' }],
  selectedSourceIds: ['run-0'],
  variables: [{ name: 'A', color: '#111111' }],
  ...changes,
});

type BuiltSeries = {
  name: string;
  data: number[];
  silent?: boolean;
  lineStyle: { color?: string; type?: unknown };
};

module('Unit | Utility | chart-editor-option', function () {
  test('draws one line per selected variable in its color', function (assert) {
    const option = buildChartEditorOption(
      [
        entry({
          variables: [
            { name: 'A', color: '#111111' },
            { name: 'B', color: '#222222' },
          ],
        }),
      ],
      'line',
    );
    const series = option.series as BuiltSeries[];

    assert.deepEqual(
      series.map((line) => [line.name, line.data, line.lineStyle.color]),
      [
        ['Ergebnis · A', [1, 2, 3], '#111111'],
        ['Ergebnis · B', [4, 5, 6], '#222222'],
      ],
    );
    assert.deepEqual(option.xAxis.data, [0, 1, 2]);
  });

  test('draws the median of a batch and a spread band only on line charts', function (assert) {
    const batch = entry({
      runs: [
        run([1, 1, 1], [0, 0, 0]),
        run([3, 3, 3], [0, 0, 0]),
        run([5, 5, 5], [0, 0, 0]),
      ],
      sources: [
        { id: 'median', label: 'Median' },
        { id: 'tunnel', label: 'Streuung' },
      ],
      selectedSourceIds: ['median', 'tunnel'],
    });

    const line = buildChartEditorOption([batch], 'line')
      .series as BuiltSeries[];
    const median = line.find(
      (series) => series.name === 'Ergebnis · A · Median',
    );
    assert.deepEqual(median?.data, [3, 3, 3]);
    assert.strictEqual(line.filter((series) => series.silent).length, 2);

    const bar = buildChartEditorOption([batch], 'bar').series as BuiltSeries[];
    assert.deepEqual(
      bar.map((series) => series.name),
      ['Ergebnis · A · Median'],
    );
  });

  test('a pie chart divides the drawn lines at one time step and skips the bands', function (assert) {
    const option = buildChartEditorOption(
      [
        entry({
          runs: [run([1, 2, 3], [3, 6, 0]), run([1, 2, 3], [3, 6, 0])],
          sources: [
            { id: 'median', label: 'Median' },
            { id: 'tunnel', label: 'Streuung' },
          ],
          selectedSourceIds: ['median', 'tunnel'],
          variables: [
            { name: 'A', color: '#111111' },
            { name: 'B', color: '#222222' },
          ],
        }),
      ],
      'line',
    );
    const lines = pieLinesFromOption(option);

    assert.deepEqual(
      lines.map((line) => line.name),
      ['Ergebnis · A · Median', 'Ergebnis · B · Median'],
    );
    assert.strictEqual(pieStepCount(lines), 3);
    assert.deepEqual(pieSlicesAt(lines, 1), {
      slices: [
        { name: 'Ergebnis · A · Median', value: 2, color: '#111111' },
        { name: 'Ergebnis · B · Median', value: 6, color: '#222222' },
      ],
      omitted: 0,
    });
  });

  test('values at or below zero are left out of a pie chart and counted', function (assert) {
    const lines = [
      { name: 'A', data: [5] },
      { name: 'B', data: [0] },
      { name: 'C', data: [-2] },
      { name: 'D', data: [] },
    ];

    assert.deepEqual(pieSlicesAt(lines, 0), {
      slices: [{ name: 'A', value: 5, color: undefined }],
      omitted: 2,
    });
  });

  test('stacked bars contribute their own value, not the stacked difference', function (assert) {
    const lines = pieLinesFromOption({
      series: [
        { name: 'A', type: 'bar', data: [{ value: 2, rawValue: 2 }] },
        { name: 'B', type: 'bar', data: [{ value: 3, rawValue: 5 }] },
      ],
    });

    assert.deepEqual(
      pieSlicesAt(lines, 0).slices.map((slice) => slice.value),
      [2, 5],
    );
  });

  test('a series without its own color takes the resolved one', function (assert) {
    const lines = pieLinesFromOption(
      { series: [{ name: 'A', type: 'line', data: [1] }] },
      () => '#abcdef',
    );

    assert.strictEqual(lines[0]?.color, '#abcdef');
  });

  test('the pie option carries the slices with their colors', function (assert) {
    const option = buildPieOption(
      [{ name: 'A', value: 2, color: '#111111' }],
      'small',
    );
    const [pie] = option.series;

    assert.deepEqual(pie?.data, [
      { name: 'A', value: 2, itemStyle: { color: '#111111' } },
    ]);
    assert.false('legend' in option, 'the small pie has no legend');
  });
});
