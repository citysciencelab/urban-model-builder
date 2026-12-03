import { module, test } from 'qunit';
import {
  agentNamesOf,
  withAgentName,
  withPastedAgentNames,
} from 'hcu-urban-model-builder-client/utils/agent-names';

module('Unit | Utility | agent-names', function () {
  test('names are read defensively from node data', function (assert) {
    assert.deepEqual(agentNamesOf({ agentNames: ['Ada', 7, 'Bo'] }), [
      'Ada',
      '',
      'Bo',
    ]);
    assert.deepEqual(agentNamesOf({}), []);
    assert.deepEqual(agentNamesOf(null), []);
  });

  test('naming an agent fills gaps and drops trailing unnamed agents', function (assert) {
    assert.deepEqual(withAgentName([], 3, ' Cleo '), ['', '', 'Cleo']);
    assert.deepEqual(withAgentName(['Ada', '', 'Cleo'], 3, ''), ['Ada']);
    assert.deepEqual(withAgentName(['Ada'], 1, 'Abe'), ['Abe']);
  });

  test('pasted lines fill consecutive agents up to the limit', function (assert) {
    assert.deepEqual(
      withPastedAgentNames(['Ada'], 2, ['Bo', 'Cleo', 'Dan'], 3),
      ['Ada', 'Bo', 'Cleo'],
    );
    assert.deepEqual(withPastedAgentNames([], 1, ['', 'Bo'], 5), ['', 'Bo']);
  });
});
