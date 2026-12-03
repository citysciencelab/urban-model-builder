// // For more information about this file see https://dove.feathersjs.com/guides/cli/service.schemas.html
import { resolve } from '@feathersjs/schema'
import { Type, getValidator, querySyntax } from '@feathersjs/typebox'
import type { Static, TObject, TProperties, TSchema } from '@feathersjs/typebox'
import { NetworkType, PlacementType, StockTypeType, TriggerType } from 'simulation/types'

import type { HookContext } from '../../declarations.js'
import { dataValidator, queryValidator } from '../../validators.js'
import type { NodesService } from './nodes.class.js'
import { Literals, Nullable } from '../../utils/schema.js'
import { NodeType } from './nodes.shared.js'
import { nodeDataResolver } from './resolvers/data.js'
import { ParameterTypes } from '../../client.js'

const constraintsSchema = Type.Partial(
  Type.Object({
    min: Type.Optional(Type.Number()),
    max: Type.Optional(Type.Number())
  })
)

const unitsAndConstraintsSchema = Type.Object({
  units: Type.Optional(Type.String()),
  chartColor: Type.Optional(Type.String({ pattern: '^#[0-9a-fA-F]{6}$' })),
  constraints: Type.Optional(constraintsSchema)
})

const handlePositionSchema = Type.Union(
  (['left', 'top', 'right', 'bottom'] as const).map((pos) => Type.Literal(pos))
)

export const variableNodeSchema = Type.Object({
  value: Type.Optional(Type.String()),
  ...unitsAndConstraintsSchema.properties
})

export const stockNodeSchema = Type.Object({
  initial: Type.Optional(Type.String()),
  type: Type.Optional(Literals<StockTypeType>('Conveyor', 'Store')),
  delay: Type.Optional(Type.String()),
  nonNegative: Type.Optional(Type.Boolean()),
  ...unitsAndConstraintsSchema.properties
})

export const flowNodeSchema = Type.Object({
  rate: Type.Optional(Type.String()),
  nonNegative: Type.Optional(Type.Boolean()),
  direction: Type.Optional(handlePositionSchema),
  ...unitsAndConstraintsSchema.properties
})

export const converterNodeSchema = Type.Object({
  values: Type.Optional(
    Type.Array(
      Type.Object({
        x: Type.Number(),
        y: Type.Number()
      })
    )
  ),
  interpolation: Type.Optional(Type.Union([Type.Literal('Linear'), Type.Literal('Discrete')])),
  ...unitsAndConstraintsSchema.properties
})

export const stateNodeSchema = Type.Object({
  startActive: Type.Optional(Type.String()),
  residency: Type.Optional(Type.String())
})

// Free labels on input parameters, shown and filterable in the scenario panel.
export const tagsNodeSchema = Type.Object({
  tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 40 })))
})

export const actionNodeSchema = Type.Object({
  value: Type.Optional(Type.String()),
  recalculate: Type.Optional(Type.Boolean()),
  repeat: Type.Optional(Type.Boolean()),
  trigger: Type.Optional(Literals<TriggerType>('Condition', 'Probability', 'Timeout')),
  action: Type.Optional(Type.String())
})

export const transitionNodeSchema = Type.Object({
  value: Type.Optional(Type.String()),
  recalculate: Type.Optional(Type.Boolean()),
  repeat: Type.Optional(Type.Boolean()),
  trigger: Type.Optional(Literals<TriggerType>('Condition', 'Probability', 'Timeout')),
  direction: Type.Optional(handlePositionSchema),
  constraints: Type.Optional(constraintsSchema)
})

export const populationNodeSchema = Type.Object({
  populationSize: Type.Optional(Type.Number()),
  geoUnits: Type.Optional(Type.String()),
  geoWidth: Type.Optional(Type.String()),
  geoHeight: Type.Optional(Type.String()),
  geoWrapAround: Type.Optional(Type.Boolean()),
  geoPlacementType: Type.Optional(
    Literals<PlacementType>('Custom Function', 'Ellipse', 'Grid', 'Network', 'Random')
  ),
  geoPlacementFunction: Type.Optional(Type.String()),
  networkType: Type.Optional(Literals<NetworkType>('Custom Function', 'None')),
  networkFunction: Type.Optional(Type.String()),
  // Display names of individual agents: entry i names agent i + 1 (its
  // `Index()`); empty strings leave an agent unnamed. Only used to label and
  // track agents in results, not by the simulation.
  agentNames: Type.Optional(Type.Array(Type.String({ maxLength: 255 })))
})

export const ogcFeatureNodeSchema = Type.Object(
  {
    endpointId: Type.Optional(Type.String()),
    baseUrl: Type.Optional(Type.String()),
    apiType: Type.Optional(Type.String()),
    apiId: Type.Optional(Type.String()),
    sourceUrl: Type.Optional(Type.String()),
    collectionId: Type.Optional(Type.String()),
    query: Type.Optional(
      Type.Object(
        {
          limit: Type.Optional(Type.Number()),
          offset: Type.Optional(Type.Number()),
          skipGeometry: Type.Optional(Type.Boolean()),
          properties: Type.Optional(Type.Array(Type.String())),
          propertyFilters: Type.Optional(
            Type.Record(
              Type.String(),
              Type.Object({
                value: Type.String(),
                operator: Type.Optional(Type.String())
              })
            )
          )
        },
        { additionalProperties: true }
      )
    ),
    dataTransform: Type.Optional(
      Type.Object({
        keyProperty: Type.Optional(Type.String()),
        valueProperties: Type.Optional(Type.Array(Type.String())),
        // Output only the number of matching features instead of their values.
        count: Type.Optional(Type.Boolean())
      })
    )
  },
  { additionalProperties: false }
)

export const subModelNodeSchema = Type.Object({
  modelId: Type.Optional(Type.String({ format: 'uuid' })),
  modelVersionId: Type.Optional(Type.String({ format: 'uuid' })),
  importedFolderId: Type.Optional(Type.String({ format: 'uuid' })),
  inputs: Type.Optional(Type.Array(Type.Object({
    id: Type.String({ format: 'uuid' }),
    name: Type.String(),
    defaultValue: Type.String(),
    internalNodeId: Type.Optional(Type.String({ format: 'uuid' }))
  }))),
  outputs: Type.Optional(Type.Array(Type.Object({
    id: Type.String({ format: 'uuid' }),
    name: Type.String(),
    internalNodeId: Type.Optional(Type.String({ format: 'uuid' }))
  }))),
  isSubModelInternal: Type.Optional(Type.Boolean()),
  subModelInstanceId: Type.Optional(Type.String({ format: 'uuid' })),
  sourceNodeId: Type.Optional(Type.String({ format: 'uuid' })),
  isSubModelOutput: Type.Optional(Type.Boolean())
})

export const containerNodeSchema = Type.Object({
  collapsed: Type.Optional(Type.Boolean())
})

// Main data model schema
export const nodesSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    modelsVersionsId: Type.String({ format: 'uuid' }),
    type: Type.Enum(NodeType),
    name: Nullable(Type.String()),
    description: Nullable(Type.String()),
    data: Type.Intersect([
      variableNodeSchema,
      stockNodeSchema,
      flowNodeSchema,
      converterNodeSchema,
      stateNodeSchema,
      actionNodeSchema,
      transitionNodeSchema,
      populationNodeSchema,
      ogcFeatureNodeSchema,
      subModelNodeSchema,
      containerNodeSchema,
      tagsNodeSchema
    ]),
    position: Type.Object({
      x: Type.Number(),
      y: Type.Number()
    }),
    height: Nullable(Type.Number()),
    width: Nullable(Type.Number()),
    parentId: Nullable(Type.String({ format: 'uuid' })),
    isParameter: Type.Boolean(),
    parameterMin: Nullable(Type.Number()),
    parameterMax: Nullable(Type.Number()),
    parameterStep: Nullable(Type.Number()),
    parameterType: Nullable(Literals<ParameterTypes>('boolean', 'slider', 'select')),
    parameterOptions: Nullable(
      Type.Object({
        data: Type.Array(
          Type.Object({
            value: Type.Number(),
            label: Type.String()
          })
        )
      })
    ),
    isOutputParameter: Type.Boolean(),
    ghostParentId: Nullable(Type.String({ format: 'uuid' }))
  },
  { $id: 'Nodes', additionalProperties: false }
)
export type Nodes = Static<typeof nodesSchema>
export const nodesValidator = getValidator(nodesSchema, dataValidator)
export const nodesResolver = resolve<Nodes, HookContext<NodesService>>({
  data: nodeDataResolver
})

export const nodesExternalResolver = resolve<Nodes, HookContext<NodesService>>({})

// Schema for creating new entries
export const nodesDataSchema = Type.Pick(
  nodesSchema,
  [
    'modelsVersionsId',
    'type',
    'name',
    'description',
    'position',
    'data',
    'height',
    'width',
    'parentId',
    'isParameter',
    'isOutputParameter',
    'parameterType',
    'parameterMin',
    'parameterMax',
    'parameterStep',
    'parameterOptions',
    'isOutputParameter',
    'ghostParentId'
  ],
  {
    $id: 'NodesData'
  }
)
export type NodesData = Static<typeof nodesDataSchema>
export const nodesDataValidator = getValidator(nodesDataSchema, dataValidator)
export const nodesDataResolver = resolve<Nodes, HookContext<NodesService>>({})

// Schema for updating existing entries
export const nodesPatchSchema = Type.Partial(nodesSchema, {
  $id: 'NodesPatch'
})
export type NodesPatch = Static<typeof nodesPatchSchema>
export const nodesPatchValidator = getValidator(nodesPatchSchema, dataValidator)
export const nodesPatchResolver = resolve<Nodes, HookContext<NodesService>>({})

// Schema for allowed query properties
export const nodesQueryProperties = Type.Pick(nodesSchema, [
  'id',
  'modelsVersionsId',
  'type',
  'name',
  'position',
  'data',
  'height',
  'width',
  'parentId',
  'ghostParentId',
  'isParameter',
  'isOutputParameter'
])
export const nodesQuerySchema = Type.Intersect(
  [
    querySyntax(nodesQueryProperties),
    // Add additional query properties here
    Type.Object({}, { additionalProperties: false })
  ],
  { additionalProperties: false }
)
export type NodesQuery = Static<typeof nodesQuerySchema>
export const nodesQueryValidator = getValidator(nodesQuerySchema, queryValidator)
export const nodesQueryResolver = resolve<NodesQuery, HookContext<NodesService>>({})
