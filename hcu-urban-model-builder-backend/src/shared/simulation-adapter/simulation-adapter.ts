import { Model } from 'simulation'
import { Nodes, NodeType } from '../../services/nodes/nodes.shared.js'
import {
  Agent,
  Container,
  Converter,
  Flow,
  Population,
  Primitive,
  State,
  Stock,
  Transition,
  ValuedPrimitive
} from 'simulation/blocks'
import { Edges, EdgeType } from '../../services/edges/edges.shared.js'
import { ModelsVersions } from '../../services/models-versions/models-versions.shared.js'
import { primitiveFactory } from './primitive-factory.js'
import { OgcEndpoint } from './ogc-endpoints.js'
import { Results } from 'simulation/Results'
import { Logger } from 'winston'
import { ClientApplication } from '../../client.js'
import { Application } from '../../declarations.js'
import { SimulationError } from './simulation-error.js'
import _ from 'lodash'

type PopulationNodeResult = {
  id: string
  location: [number, number]
  state: number[]
}[][]

type SimulationResultSeries = number[] | number[][] | Record<string, number>[] | PopulationNodeResult

type SimulationResult = {
  nodes: Record<string, { series: SimulationResultSeries }>
  times: number[]
}

/** A complete graph already available to a caller (for example, the browser store). */
export type SimulationModelData = {
  modelVersion: ModelsVersions
  nodes: Nodes[]
  edges: Edges[]
}

export const NODE_TYPE_TO_PARAMETER_NAME_MAP = {
  [NodeType.Stock]: 'initial',
  [NodeType.Variable]: 'value',
  [NodeType.Flow]: 'rate',
  [NodeType.State]: 'startActive',
  [NodeType.Transition]: 'value',
  [NodeType.Population]: 'populationSize'
} as const

export class SimulationAdapter<T extends ClientApplication | Application> {
  private app: ClientApplication
  private model: Model | null = null
  private nodeIdPrimitiveMapWithGhosts = new Map<string, Primitive>()
  private nodeIdPrimitiveMapWithoutGhosts = new Map<string, Primitive>()
  private ghostParentToChildIdMap = new Map<string, string[]>()
  private primitiveIdNodeIdMap: Map<string, string> = new Map()
  private primitiveIdTypeMap = new Map<string, NodeType>()
  private outputParameterNodesIds: Set<string> = new Set()
  private subModelOutputPortPrimitiveMap = new Map<string, Primitive>()
  private simulationResultBeforeSerialization: Results | null = null
  private ogcEndpoints: OgcEndpoint[] | null = null

  constructor(
    app: T,
    private modelVersionId: string,
    private nodeIdToParameterValueMap: Map<string, number>,
    private logger: Logger | typeof console = console,
    private readonly inMemoryData?: SimulationModelData
  ) {
    this.app = app as ClientApplication
  }

  public async simulate() {
    this.model = await this.createSimulationModel()

    try {
      await this.createModelPrimitives(this.model)

      await this.addGhostNodesToPrimitiveMap()

      await this.assignPrimitiveParents()

      await this.assignConverterInput()

      await this.assignAgentPopulation()

      await this.createModelRelationsByEdges(this.model)

      this.simulationResultBeforeSerialization = this.model.simulate()

      return this
    } catch (error: any) {
      if (error instanceof SimulationError) {
        throw error
      }
      throw new SimulationError(error.message, {
        nodeId: this.primitiveIdNodeIdMap.get(error.primitive?.id) || null
      })
    }
  }

  public getResults() {
    return this.serializeSimulationResult()
  }

  public getResultsForUMP() {
    return this.serializeSimulationResultForUMP()
  }

  private async createSimulationModel() {
    const modelInDB = await this.getModelVersion()

    const model = new Model({
      timeUnits: modelInDB.timeUnits || undefined,
      timeStart: modelInDB.timeStart || undefined,
      timeStep: modelInDB.timeStep || 1,
      timeLength: modelInDB.timeLength || undefined,
      algorithm: modelInDB.algorithm || undefined
    })

    model.globals = modelInDB.globals || ''
    this.ogcEndpoints = modelInDB.ogcEndpoints ?? null

    return model
  }

  private async createModelPrimitives(model: Model) {
    // Do this in memory rather than through `$nin`: the simulation is an
    // internal server call, and the visible SubModel must never reach the
    // primitive factory regardless of query-adapter behaviour.
    const nodes = await this.getNodes((node) => ![NodeType.Ghost, NodeType.SubModel].includes(node.type))

    for (const node of nodes) {
      const simulationPrimitive = await primitiveFactory(model, node, { ogcEndpoints: this.ogcEndpoints })

      this.setParameter(node, simulationPrimitive)

      this.nodeIdPrimitiveMapWithGhosts.set(node.id, simulationPrimitive)
      this.nodeIdPrimitiveMapWithoutGhosts.set(node.id, simulationPrimitive)
      this.primitiveIdNodeIdMap.set(simulationPrimitive.id, node.id)
      this.primitiveIdTypeMap.set(simulationPrimitive.id, node.type)
      if (node.isOutputParameter) {
        this.outputParameterNodesIds.add(node.id)
      }
    }

    // A sub-model is a visual interface, not a primitive itself. When it is
    // selected as an output parameter, expose every marked internal output as
    // a regular result series.
    const subModels = await this.getNodes((node) => node.type === NodeType.SubModel)
    for (const subModel of subModels) {
      for (const output of subModel.data.outputs || []) {
        if (output.internalNodeId) {
          const outputPrimitive = this.nodeIdPrimitiveMapWithGhosts.get(output.internalNodeId)
          if (outputPrimitive) {
            this.subModelOutputPortPrimitiveMap.set(
              `${subModel.id}:submodel-output-${output.id}`,
              outputPrimitive
            )
            if (subModel.isOutputParameter) {
              this.outputParameterNodesIds.add(output.internalNodeId)
            }
          }
        }
      }
    }
  }

  private async addGhostNodesToPrimitiveMap() {
    const ghostNodes = await this.getNodes((node) => node.type === NodeType.Ghost)

    for (const ghostNode of ghostNodes) {
      if (!ghostNode.ghostParentId) {
        throw new SimulationError('Ghost node must have a ghost parent', { nodeId: ghostNode.id })
      }
      const ghostParent = this.nodeIdPrimitiveMapWithGhosts.get(ghostNode.ghostParentId!)
      if (!ghostParent) {
        throw new SimulationError('Ghost parent not found', { nodeId: ghostNode.id })
      }
      this.nodeIdPrimitiveMapWithGhosts.set(ghostNode.id, ghostParent)
      if (this.ghostParentToChildIdMap.has(ghostNode.ghostParentId)) {
        this.ghostParentToChildIdMap.get(ghostNode.ghostParentId)!.push(ghostNode.id)
      } else {
        this.ghostParentToChildIdMap.set(ghostNode.ghostParentId, [ghostNode.id])
      }
    }
  }

  private async assignPrimitiveParents() {
    const nodesWithParent = await this.getNodes((node) => node.parentId != null)

    for (const node of nodesWithParent) {
      if (node.type === NodeType.SubModel) {
        continue
      }
      const parentPrimitive = this.nodeIdPrimitiveMapWithGhosts.get(node.parentId!) as Container
      const childPrimitive = this.nodeIdPrimitiveMapWithGhosts.get(node.id) as Primitive
      // The visible sub-model is deliberately only an interface. Its folder is a
      // canvas grouping aid, not a simulation container for the imported graph.
      if (!childPrimitive || !parentPrimitive) {
        continue
      }
      childPrimitive.parent = parentPrimitive
    }
  }

  private async assignConverterInput() {
    const converterNodes = await this.getNodes((node) => node.type === NodeType.Converter)

    for (const node of converterNodes) {
      const ghostChildren = this.ghostParentToChildIdMap.get(node.id) || []
      const converterInputEdges = await this.getEdges((edge) =>
        [node.id, ...ghostChildren].includes(edge.targetId)
      )

      if (converterInputEdges.length > 1) {
        throw new SimulationError('Converter node must have only one input node', { nodeId: node.id })
      }
      if (converterInputEdges.length === 0) {
        console.debug('Converter node has no input node. Has input type time')
        continue
      }

      const converterInputEdge = converterInputEdges[0]!
      const converter = this.nodeIdPrimitiveMapWithGhosts.get(node.id) as Converter
      const inputNode = this.nodeIdPrimitiveMapWithGhosts.get(converterInputEdge.sourceId) as ValuedPrimitive
      converter.input = inputNode
    }
  }

  private async assignAgentPopulation() {
    const populationNodes = await this.getNodes((node) => node.type === NodeType.Population)

    for (const node of populationNodes) {
      const ghostChildren = this.ghostParentToChildIdMap.get(node.id) || []
      const agentPopulationEdges = await this.getEdges(
        (edge) =>
          edge.type === EdgeType.AgentPopulation && [node.id, ...ghostChildren].includes(edge.targetId)
      )

      if (agentPopulationEdges.length > 1) {
        throw new SimulationError('Population node must have only one agent node', { nodeId: node.id })
      }
      if (agentPopulationEdges.length === 0) {
        console.debug('Population node has no agent node')
        continue
      }

      const agentPopulationEdge = agentPopulationEdges[0]!
      const agent = this.nodeIdPrimitiveMapWithGhosts.get(agentPopulationEdge.sourceId) as Agent
      const population = this.nodeIdPrimitiveMapWithGhosts.get(node.id) as Population
      population.agentBase = agent
    }
  }

  private async createModelRelationsByEdges(model: Model) {
    const edges = await this.getEdges()

    for (const edge of edges) {
      if (edge.type === EdgeType.Link) {
        const sourcePrimitive =
          this.nodeIdPrimitiveMapWithGhosts.get(edge.sourceId) ||
          this.subModelOutputPortPrimitiveMap.get(`${edge.sourceId}:${edge.sourceHandle}`)
        const targetPrimitive = this.nodeIdPrimitiveMapWithGhosts.get(edge.targetId)
        if (sourcePrimitive && targetPrimitive) {
          model.Link(sourcePrimitive, targetPrimitive)
        }
      } else if (edge.type === EdgeType.Flow) {
        this.setPrimitiveStartEndByEdge(edge, 'flow')
      } else if (edge.type === EdgeType.Transition) {
        this.setPrimitiveStartEndByEdge(edge, 'transition')
      }
      // else if (edge.type === EdgeType.AgentPopulation) {
      //   const population = this.nodeIdPrimitiveMapWithGhosts.get(edge.targetId) as Population
      //   const agent = this.nodeIdPrimitiveMapWithGhosts.get(edge.sourceId) as Agent
      //   population.agentBase = agent
      // }
    }
  }

  private async getModelVersion() {
    if (this.inMemoryData) {
      return this.inMemoryData.modelVersion
    }
    return this.app.service('models-versions').get(this.modelVersionId)
  }

  private async getNodes(predicate: (node: Nodes) => boolean = () => true) {
    if (this.inMemoryData) {
      return this.inMemoryData.nodes.filter(predicate)
    }

    const result = await this.app.service('nodes').find({
      query: { modelsVersionsId: this.modelVersionId }
    })
    return result.data.filter(predicate)
  }

  private async getEdges(predicate: (edge: Edges) => boolean = () => true) {
    if (this.inMemoryData) {
      return this.inMemoryData.edges.filter(predicate)
    }

    const result = await this.app.service('edges').find({
      query: { modelsVersionsId: this.modelVersionId }
    })
    return result.data.filter(predicate)
  }

  private serializeSimulationResult() {
    if (!this.simulationResultBeforeSerialization) {
      throw new Error('Simulation result is not available')
    }

    const simulationResult = this.simulationResultBeforeSerialization
    const resultData: SimulationResult = {
      nodes: {},
      times: simulationResult.times()
    }
    for (const [nodeId, primitive] of this.nodeIdPrimitiveMapWithoutGhosts) {
      if (!this.outputParameterNodesIds.has(nodeId)) {
        continue
      }

      if (primitive.id in (simulationResult._data.children || {})) {
        const primitiveResult = simulationResult.series(primitive)

        let series: number[] | PopulationNodeResult = []
        if (NodeType.Population === this.primitiveIdTypeMap.get(primitive.id)) {
          series = primitiveResult.map((value: any) =>
            value.current.map(
              (item: {
                instanceId: string
                state: { id: string }[]
                location: { items: [number, number] }
              }) => ({
                id: item.instanceId,
                location: item.location.items,
                state: item.state?.map((s: { id: string }) => this.primitiveIdNodeIdMap.get(s.id)) || []
              })
            )
          )
        } else {
          series = primitiveResult
        }

        resultData.nodes[nodeId] = {
          series
        }
      } else {
        this.logger.debug('No result for primitive with id:', primitive.id)
      }
    }

    return resultData
  }

  private serializeSimulationResultForUMP() {
    const simulationResult = this.simulationResultBeforeSerialization
    if (!simulationResult) {
      throw new Error('Simulation result is not available')
    }
    if (!this.model) {
      throw new Error('Model is not available')
    }

    const resultData: Record<string, any> = {
      periods: simulationResult._data.periods,
      timeUnits: simulationResult.timeUnits,
      timeStep: this.model.timeStep,
      timeStart: this.model.timeStart,
      timeLength: this.model.timeLength
    }

    for (const [nodeId, primitive] of this.nodeIdPrimitiveMapWithoutGhosts) {
      if (
        primitive.id in (simulationResult._data.children || {}) &&
        this.outputParameterNodesIds.has(nodeId)
      ) {
        resultData[_.snakeCase(primitive.name)] = simulationResult.series(primitive)
      }
    }
    return resultData
  }

  private setPrimitiveStartEndByEdge<T extends 'flow' | 'transition'>(edge: Edges, handlePrefix: T) {
    if (edge.sourceHandle.startsWith(handlePrefix)) {
      const flowOrTransition = this.nodeIdPrimitiveMapWithGhosts.get(edge.sourceId) as T extends 'flow'
        ? Flow
        : Transition

      flowOrTransition.end = this.nodeIdPrimitiveMapWithGhosts.get(edge.targetId) as T extends 'flow'
        ? Stock
        : State
    } else if (edge.targetHandle.startsWith(handlePrefix)) {
      const flowOrTransition = this.nodeIdPrimitiveMapWithGhosts.get(edge.targetId) as T extends 'flow'
        ? Flow
        : Transition

      flowOrTransition.start = this.nodeIdPrimitiveMapWithGhosts.get(edge.sourceId) as T extends 'flow'
        ? Stock
        : State
    } else {
      throw new Error(`Invalid ${handlePrefix} edge. Must have a ${handlePrefix} handle. Edge id: ${edge.id}`)
    }
  }

  private setParameter(node: Nodes, simulationPrimitive: Primitive) {
    if (this.nodeIdToParameterValueMap.has(node.id)) {
      const type = node.type
      if (!this.isParameterNodeType(type)) {
        throw new Error('Node type does not have a corresponding parameter name')
      }
      const parameterName = NODE_TYPE_TO_PARAMETER_NAME_MAP[type]
      ;(simulationPrimitive as any)[parameterName] = this.nodeIdToParameterValueMap.get(node.id)
    }
  }

  private isParameterNodeType(type: NodeType): type is keyof typeof NODE_TYPE_TO_PARAMETER_NAME_MAP {
    return type in NODE_TYPE_TO_PARAMETER_NAME_MAP
  }
}
