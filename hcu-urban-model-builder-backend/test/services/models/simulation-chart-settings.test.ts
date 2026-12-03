import assert from 'assert'
import type { Params } from '@feathersjs/feathers'
import { app } from '../../../src/app.js'

const chartConfig = (resultId: string | null = null) => ({
  chartMode: 'line' as const,
  tightYAxis: true,
  entries: [
    {
      resultId,
      resultName: 'Simulation 1',
      sourceIds: ['median'],
      variables: [{ name: 'Population', color: '#5470c6' }]
    }
  ]
})

const rejectsWith = async (promise: Promise<unknown>, name: string) =>
  assert.rejects(promise, (error: any) => {
    assert.strictEqual(error.name, name)
    return true
  })

describe('models service output groups and saved charts', () => {
  let params: Params
  let otherParams: Params
  let modelId: string
  let modelsVersionsId: string

  before(async () => {
    await app.get('postgresqlClient').table('models').del()
    await app.get('postgresqlClient').table('users').del()

    const user = await app.service('users').create({ email: 'chart-settings@example.com' })
    const otherUser = await app.service('users').create({ email: 'chart-settings-other@example.com' })
    params = { user, authenticated: true, provider: 'socketio' }
    otherParams = { user: otherUser, authenticated: true, provider: 'socketio' }

    // Created as an external call, so the owner role and the first draft version are set up as in the app.
    const model = await app.service('models').create({ internalName: 'Chart settings' }, params)
    modelId = model.id
    modelsVersionsId = (await app.service('models').get(model.id, { user })).latestDraftVersionId!
  })

  after(async () => {
    await app.get('postgresqlClient').table('models').del()
  })

  describe('output groups', () => {
    it('saves, lists, updates and deletes a group', async () => {
      const saved = await app
        .service('models')
        .saveSimulationOutputGroup({ modelsVersionsId, name: 'Stocks', variables: ['A', 'B', 'A'] }, params)
      assert.deepStrictEqual(saved.variables, ['A', 'B'])

      const updated = await app
        .service('models')
        .saveSimulationOutputGroup(
          { modelsVersionsId, id: saved.id, name: 'Stocks', variables: ['C'] },
          params
        )
      assert.strictEqual(updated.id, saved.id)
      assert.deepStrictEqual(updated.variables, ['C'])

      const groups = await app.service('models').findSimulationOutputGroups({ modelsVersionsId }, params)
      assert.deepStrictEqual(
        groups.map((group: any) => [group.name, group.variables]),
        [['Stocks', ['C']]]
      )

      await app.service('models').deleteSimulationOutputGroup({ id: saved.id }, params)
      const afterDelete = await app.service('models').findSimulationOutputGroups({ modelsVersionsId }, params)
      assert.strictEqual(afterDelete.length, 0)
    })

    it('rejects a group without variables', async () => {
      await rejectsWith(
        app
          .service('models')
          .saveSimulationOutputGroup({ modelsVersionsId, name: 'Empty', variables: [] }, params),
        'BadRequest'
      )
    })

    it('keeps the groups of a version from users without access', async () => {
      await rejectsWith(
        app.service('models').findSimulationOutputGroups({ modelsVersionsId }, otherParams),
        'Forbidden'
      )
      await rejectsWith(
        app
          .service('models')
          .saveSimulationOutputGroup({ modelsVersionsId, name: 'Foreign', variables: ['A'] }, otherParams),
        'Forbidden'
      )
    })
  })

  describe('saved charts', () => {
    it('saves, lists, updates and deletes a chart', async () => {
      const saved = await app
        .service('models')
        .saveSimulationChart({ modelsVersionsId, name: 'Overview', config: chartConfig() }, params)
      assert.deepStrictEqual(saved.config, chartConfig())

      const pie = { ...chartConfig(), pie: { timeIndex: 3 } }
      const updated = await app
        .service('models')
        .saveSimulationChart({ modelsVersionsId, id: saved.id, name: 'Shares', config: pie }, params)
      assert.strictEqual(updated.name, 'Shares')
      assert.deepStrictEqual(updated.config.pie, { timeIndex: 3 })

      const charts = await app.service('models').findSimulationCharts({ modelsVersionsId }, params)
      assert.deepStrictEqual(
        charts.map((chart: any) => chart.name),
        ['Shares']
      )

      await app.service('models').deleteSimulationChart({ id: saved.id }, params)
      assert.strictEqual(
        (await app.service('models').findSimulationCharts({ modelsVersionsId }, params)).length,
        0
      )
    })

    it('compares only results of its own model version', async () => {
      const result = await app
        .service('models')
        .saveSimulationResult(
          { modelsVersionsId, name: 'Compared', scenario: {}, result: { nodes: {}, times: [0] } },
          params
        )
      const saved = await app
        .service('models')
        .saveSimulationChart({ modelsVersionsId, name: 'Comparison', config: chartConfig(result.id) }, params)
      assert.strictEqual(saved.config.entries[0].resultId, result.id)

      const otherModel = await app.service('models').create({ internalName: 'Other' }, params)
      const otherVersionId = (await app.service('models').get(otherModel.id, { user: params.user }))
        .latestDraftVersionId!
      await rejectsWith(
        app
          .service('models')
          .saveSimulationChart(
            { modelsVersionsId: otherVersionId, name: 'Foreign', config: chartConfig(result.id) },
            params
          ),
        'BadRequest'
      )
      await app.service('models').deleteSimulationChart({ id: saved.id }, params)
    })

    it('rejects an invalid configuration', async () => {
      await rejectsWith(
        app
          .service('models')
          .saveSimulationChart(
            { modelsVersionsId, name: 'Broken', config: { ...chartConfig(), chartMode: 'radar' } as any },
            params
          ),
        'BadRequest'
      )
    })
  })

  describe('version cloning', () => {
    it('carries groups and charts over to a new draft version', async () => {
      const result = await app
        .service('models')
        .saveSimulationResult(
          { modelsVersionsId, name: 'Old result', scenario: {}, result: { nodes: {}, times: [0] } },
          params
        )
      await app
        .service('models')
        .saveSimulationOutputGroup({ modelsVersionsId, name: 'Carried', variables: ['A'] }, params)
      await app.service('models').saveSimulationChart(
        {
          modelsVersionsId,
          name: 'Mixed',
          config: { ...chartConfig(), entries: [...chartConfig().entries, ...chartConfig(result.id).entries] }
        },
        params
      )
      await app
        .service('models')
        .saveSimulationChart(
          { modelsVersionsId, name: 'Only old result', config: chartConfig(result.id) },
          params
        )

      const draft = await app.service('models').newDraft({ id: modelId }, { user: params.user })

      const groups = await app
        .service('models')
        .findSimulationOutputGroups({ modelsVersionsId: draft.id }, params)
      assert.deepStrictEqual(
        groups.map((group: any) => [group.name, group.variables]),
        [['Carried', ['A']]]
      )
      // Only the share drawn from the shown result carries over; a chart that
      // only compared results of the old version is left behind.
      const charts = await app.service('models').findSimulationCharts({ modelsVersionsId: draft.id }, params)
      assert.deepStrictEqual(
        charts.map((chart: any) => [chart.name, chart.config.entries.map((entry: any) => entry.resultId)]),
        [['Mixed', [null]]]
      )
    })
  })
})
