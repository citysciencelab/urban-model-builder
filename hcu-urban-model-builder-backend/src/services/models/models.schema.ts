// // For more information about this file see https://dove.feathersjs.com/guides/cli/service.schemas.html
import { resolve } from '@feathersjs/schema'
import { Type, getValidator, querySyntax } from '@feathersjs/typebox'
import type { Static } from '@feathersjs/typebox'

import type { HookContext } from '../../declarations.js'
import { dataValidator, queryValidator } from '../../validators.js'
import type { ModelsService } from './models.class.js'
import { Nullable } from '../../utils/schema.js'

// Main data model schema
export const modelsSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    internalName: Type.String(),
    publicName: Type.String(),
    description: Nullable(Type.String()),
    latestPublishedVersionId: Nullable(Type.String({ format: 'uuid' })),
    latestDraftVersionId: Nullable(Type.String()),
    currentMinorVersion: Type.Number(),
    currentMajorVersion: Type.Number(),
    currentDraftVersion: Type.Number(),
    globalUuid: Nullable(Type.String()),
    forkedFromVersionId: Nullable(Type.String({ format: 'uuid' })),
    createdBy: Type.Optional(Type.String({ format: 'uuid' })),
    createdAt: Type.String({ format: 'date-time' }),
    updatedAt: Nullable(Type.String({ format: 'date-time' })),
    deletedAt: Nullable(Type.String({ format: 'date-time' })),
    role: Nullable(Type.Number())
  },
  { $id: 'Models', additionalProperties: false }
)
export type Models = Static<typeof modelsSchema>
export const modelsValidator = getValidator(modelsSchema, dataValidator)
export const modelsResolver = resolve<Models, HookContext<ModelsService>>({})

export const modelsExternalResolver = resolve<Models, HookContext<ModelsService>>({})

// Schema for creating new entries
export const modelsDataSchema = Type.Pick(
  modelsSchema,
  ['internalName', 'description', 'globalUuid', 'forkedFromVersionId', 'createdBy', 'updatedAt'],
  {
    $id: 'ModelsData'
  }
)
export type ModelsData = Static<typeof modelsDataSchema>
export const modelsDataValidator = getValidator(modelsDataSchema, dataValidator)
export const modelsDataResolver = resolve<Models, HookContext<ModelsService>>({})

// Schema for updating existing entries
export const modelsPatchSchema = Type.Partial(modelsSchema, {
  $id: 'ModelsPatch'
})
export type ModelsPatch = Static<typeof modelsPatchSchema>
export const modelsPatchValidator = getValidator(modelsPatchSchema, dataValidator)
export const modelsPatchResolver = resolve<Models, HookContext<ModelsService>>({})

// Schema for allowed query properties
export const modelsQueryProperties = Type.Pick(modelsSchema, [
  'id',
  'internalName',
  'globalUuid',
  'forkedFromVersionId',
  'createdAt',
  'deletedAt',
  'updatedAt',
  'createdBy',
  'role'
])
export const modelsQuerySchema = Type.Intersect(
  [
    querySyntax(modelsQueryProperties, {
      internalName: {
        $ilike: Type.String()
      }
    }),
    // Add additional query properties here
    Type.Object(
      {
        $me: Type.Optional(Type.Boolean()),
        $public: Type.Optional(Type.Boolean())
      },
      { additionalProperties: false }
    )
  ],
  { additionalProperties: false }
)
export type ModelsQuery = Static<typeof modelsQuerySchema>
export const modelsQueryValidator = getValidator(modelsQuerySchema, queryValidator)
export const modelsQueryResolver = resolve<ModelsQuery, HookContext<ModelsService>>({})

// Schema for custom method: simulate
export const modelsSimulateSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    nodeIdToParameterValueMap: Type.Optional(Type.Record(Type.String(), Type.Number()))
  },
  { $id: 'ModelsSimulate', additionalProperties: false }
)
export type ModelsSimulate = Static<typeof modelsSimulateSchema>
export const modelsSimulateValidator = getValidator(modelsSimulateSchema, dataValidator)
export const modelsSimulateResolver = resolve<ModelsSimulate, HookContext<ModelsService>>({})

// Schema for custom method: newDraft
export const modelsNewDraftSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' })
  },
  { $id: 'ModelsNewDraft', additionalProperties: false }
)
export type ModelsNewDraft = Static<typeof modelsNewDraftSchema>
export const modelsNewDraftSimulateValidator = getValidator(modelsNewDraftSchema, dataValidator)
export const modelsNewDraftSimulateResolver = resolve<ModelsNewDraft, HookContext<ModelsService>>({})

// Schema for custom method: publishMinor
export const modelsPublishSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    notes: Type.String(),
    publishedToUMP: Nullable(Type.Union([Type.Literal('Yes'), Type.Literal('No')])),
    modelsVersionsId: Type.String({ format: 'uuid' })
  },
  { $id: 'ModelsPublish', additionalProperties: false }
)
export type ModelsPublish = Static<typeof modelsPublishSchema>
export const modelsPublishValidator = getValidator(modelsPublishSchema, dataValidator)
export const modelsPublishResolver = resolve<ModelsPublish, HookContext<ModelsService>>({})

// Schema for custom method: cloneVersion
export const modelsCloneVersionSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    internalName: Type.String()
  },
  { $id: 'ModelsCloneVersion', additionalProperties: false }
)
export type ModelsCloneVersion = Static<typeof modelsCloneVersionSchema>
export const modelsCloneVersionValidator = getValidator(modelsCloneVersionSchema, dataValidator)
export const modelsCloneVersionResolver = resolve<ModelsCloneVersion, HookContext<ModelsService>>({})

export const modelsExportSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' })
  },
  { $id: 'ModelsExport', additionalProperties: false }
)
export type ModelsExport = Static<typeof modelsExportSchema>
export const modelsExportValidator = getValidator(modelsExportSchema, dataValidator)
export const modelsExportResolver = resolve<ModelsExport, HookContext<ModelsService>>({})

export const modelsImportSchema = Type.Object(
  {
    payload: Type.Any(),
    internalName: Type.Optional(Type.String())
  },
  { $id: 'ModelsImport', additionalProperties: false }
)
export type ModelsImport = Static<typeof modelsImportSchema>
export const modelsImportValidator = getValidator(modelsImportSchema, dataValidator)
export const modelsImportResolver = resolve<ModelsImport, HookContext<ModelsService>>({})

export const simulationResultCreateSchema = Type.Object({
  modelsVersionsId: Type.String({ format: 'uuid' }),
  // The preset selected when the simulation was started. Its name is stored
  // with the result, so it stays readable after the preset is deleted.
  scenariosId: Type.Optional(Type.String({ format: 'uuid' })),
  scenarioName: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
  scenario: Type.Record(Type.String(), Type.Number()),
  result: Type.Any()
})
export type SimulationResultCreate = Static<typeof simulationResultCreateSchema>
export const simulationResultCreateValidator = getValidator(simulationResultCreateSchema, dataValidator)

export const simulationResultsFindSchema = Type.Object({
  modelsVersionsId: Type.String({ format: 'uuid' }),
  // Only this result (still scoped to the model version).
  id: Type.Optional(Type.String({ format: 'uuid' })),
  // Leave out the (large) result data and report its number of runs instead.
  summary: Type.Optional(Type.Boolean()),
  $skip: Type.Optional(Type.Integer({ minimum: 0 })),
  $limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 }))
})
export type SimulationResultsFind = Static<typeof simulationResultsFindSchema>
export const simulationResultsFindValidator = getValidator(simulationResultsFindSchema, dataValidator)

export const simulationResultRenameSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String({ minLength: 1, maxLength: 255 })
})
export type SimulationResultRename = Static<typeof simulationResultRenameSchema>
export const simulationResultRenameValidator = getValidator(simulationResultRenameSchema, dataValidator)

export const simulationResultAddRunSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  run: Type.Any(),
  scenario: Type.Record(Type.String(), Type.Number())
})
export type SimulationResultAddRun = Static<typeof simulationResultAddRunSchema>
export const simulationResultAddRunValidator = getValidator(simulationResultAddRunSchema, dataValidator)

export const simulationResultRemoveSchema = Type.Object({
  id: Type.String({ format: 'uuid' })
})
export type SimulationResultRemove = Static<typeof simulationResultRemoveSchema>
export const simulationResultRemoveValidator = getValidator(simulationResultRemoveSchema, dataValidator)

// Output variables are referenced by their chart series name (the node name,
// or "<node> - <key>" for sub-series), as the chart editor lists them.
const simulationOutputVariableNameSchema = Type.String({ minLength: 1, maxLength: 1024 })

// Lists the output groups or saved charts of a model version.
export const simulationChartSettingsFindSchema = Type.Object({
  modelsVersionsId: Type.String({ format: 'uuid' })
})
export type SimulationChartSettingsFind = Static<typeof simulationChartSettingsFindSchema>
export const simulationChartSettingsFindValidator = getValidator(
  simulationChartSettingsFindSchema,
  dataValidator
)

export const simulationChartSettingsRemoveSchema = Type.Object({
  id: Type.String({ format: 'uuid' })
})
export type SimulationChartSettingsRemove = Static<typeof simulationChartSettingsRemoveSchema>
export const simulationChartSettingsRemoveValidator = getValidator(
  simulationChartSettingsRemoveSchema,
  dataValidator
)

// Creates an output group, or updates the one with `id`.
export const simulationOutputGroupSaveSchema = Type.Object(
  {
    modelsVersionsId: Type.String({ format: 'uuid' }),
    id: Type.Optional(Type.String({ format: 'uuid' })),
    name: Type.String({ minLength: 1, maxLength: 255 }),
    variables: Type.Array(simulationOutputVariableNameSchema, { minItems: 1, maxItems: 2000 })
  },
  { additionalProperties: false }
)
export type SimulationOutputGroupSave = Static<typeof simulationOutputGroupSaveSchema>
export const simulationOutputGroupSaveValidator = getValidator(simulationOutputGroupSaveSchema, dataValidator)

// One result's share of a saved chart. `resultId` null stands for whichever
// result the chart is shown for; otherwise it is a fixed stored result of the
// same model version, drawn for comparison.
export const simulationChartEntrySchema = Type.Object(
  {
    resultId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
    // The result's name when the chart was saved, shown if it is gone.
    resultName: Type.Optional(Type.String({ maxLength: 255 })),
    // "median", "tunnel" or "run-<index>".
    sourceIds: Type.Array(Type.String({ minLength: 1, maxLength: 32 }), { maxItems: 128 }),
    variables: Type.Array(
      Type.Object(
        {
          name: simulationOutputVariableNameSchema,
          color: Type.Optional(Type.String({ maxLength: 32 }))
        },
        { additionalProperties: false }
      ),
      { minItems: 1, maxItems: 2000 }
    )
  },
  { additionalProperties: false }
)

export const simulationChartConfigSchema = Type.Object(
  {
    chartMode: Type.Union([Type.Literal('line'), Type.Literal('bar')]),
    tightYAxis: Type.Optional(Type.Boolean()),
    // Set for a pie chart of every drawn line at one time step.
    pie: Type.Optional(
      Type.Object({ timeIndex: Type.Integer({ minimum: 0 }) }, { additionalProperties: false })
    ),
    entries: Type.Array(simulationChartEntrySchema, { minItems: 1, maxItems: 100 })
  },
  { additionalProperties: false }
)
export type SimulationChartConfig = Static<typeof simulationChartConfigSchema>

// Creates a saved chart, or updates the one with `id`.
export const simulationChartSaveSchema = Type.Object(
  {
    modelsVersionsId: Type.String({ format: 'uuid' }),
    id: Type.Optional(Type.String({ format: 'uuid' })),
    name: Type.String({ minLength: 1, maxLength: 255 }),
    config: simulationChartConfigSchema
  },
  { additionalProperties: false }
)
export type SimulationChartSave = Static<typeof simulationChartSaveSchema>
export const simulationChartSaveValidator = getValidator(simulationChartSaveSchema, dataValidator)
