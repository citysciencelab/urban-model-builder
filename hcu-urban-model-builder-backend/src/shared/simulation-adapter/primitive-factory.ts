import { Model } from 'simulation'
import { Nodes, NodeType } from '../../client.js'
import { OgcApiFeaturesClient } from './ogc-api-features-client.js'
import { COORDINATES_KEY, transformFeatures } from './utils.js'

const getUnitsDefault = (node: Nodes) => {
  return node.data.units || 'Unitless'
}

const featureSourcePrimitive = async (model: Model, node: Nodes) => {
  if (!node.data.apiId || !node.data.collectionId) {
    return model.Variable({ name: node.name!, value: '{}' })
  }
  const { dataTransform, query } = node.data
  const client = new OgcApiFeaturesClient()
  const needsGeometry = dataTransform?.valueProperties?.some(
    (key) => key.startsWith('__numeric__:') || key === COORDINATES_KEY
  )
  const features = await client.fetchFeatures(node.data.apiId!, node.data.collectionId!, needsGeometry
    ? { ...query, skipGeometry: false, properties: [] } : query)

  return model.Variable({
    name: node.name!,
    // Sources that do not report numberMatched count the features fetched
    // with the node's own query (limit/offset).
    value: dataTransform?.count
      ? String(features.numberMatched ?? features.features.length)
      : transformFeatures(features.features, dataTransform?.keyProperty, dataTransform?.valueProperties)
  })
}

const simulationFactoryMap = {
  [NodeType.Stock]: (model: Model, node: Nodes) => {
    return model.Stock({
      name: node.name!,
      initial: node.data.value,
      type: node.data.type,
      delay: node.data.delay,
      nonNegative: node.data.nonNegative,
      units: getUnitsDefault(node),
      constraints: node.data.constraints || {}
    })
  },
  [NodeType.Variable]: (model: Model, node: Nodes) => {
    return model.Variable({
      name: node.name!,
      value: node.data.value,
      units: getUnitsDefault(node),
      constraints: node.data.constraints || {}
    })
  },
  [NodeType.Flow]: (model: Model, node: Nodes) => {
    return model.Flow(null, null, {
      name: node.name!,
      rate: node.data.rate,
      nonNegative: node.data.nonNegative,
      units: getUnitsDefault(node),
      constraints: node.data.constraints || {}
    })
  },
  [NodeType.Converter]: (model: Model, node: Nodes) => {
    return model.Converter({
      name: node.name!,
      values: node.data.values,
      interpolation: node.data.interpolation || 'Linear',
      units: getUnitsDefault(node),
      constraints: node.data.constraints || {}
    })
  },
  [NodeType.State]: (model: Model, node: Nodes) => {
    return model.State({
      name: node.name!,
      residency: node.data.residency,
      startActive: node.data.startActive
    })
  },
  [NodeType.Transition]: (model: Model, node: Nodes) => {
    return model.Transition(null, null, {
      name: node.name!,
      value: node.data.value,
      recalculate: node.data.recalculate,
      repeat: node.data.repeat,
      trigger: node.data.trigger,
      constraints: node.data.constraints || {}
    })
  },
  [NodeType.Action]: (model: Model, node: Nodes) => {
    return model.Action({
      name: node.name!,
      value: node.data.value,
      recalculate: node.data.recalculate,
      repeat: node.data.repeat,
      trigger: node.data.trigger,
      action: node.data.action
    })
  },
  [NodeType.Population]: (model: Model, node: Nodes) => {
    return model.Population({
      name: node.name!,
      geoHeight: node.data.geoHeight,
      geoPlacementFunction: node.data.geoPlacementFunction,
      geoPlacementType: node.data.geoPlacementType,
      geoUnits: getUnitsDefault(node),
      geoWidth: node.data.geoWidth,
      geoWrapAround: node.data.geoWrapAround,
      networkFunction: node.data.networkFunction,
      networkType: node.data.networkType,
      populationSize: node.data.populationSize
    })
  },
  [NodeType.Agent]: (model: Model, node: Nodes) => {
    return model.Agent({
      name: node.name!
    })
  },
  [NodeType.Folder]: (model: Model, node: Nodes) => {
    return model.Folder({
      name: node.name!
    })
  },
  [NodeType.Ghost]: (model: Model, node: Nodes) => {
    throw new Error('Ghost nodes are not supported. Can not create a primitive for a ghost node.')
  },
  [NodeType.OgcApiFeatures]: (model: Model, node: Nodes) => featureSourcePrimitive(model, node),
  [NodeType.UdpSources]: (model: Model, node: Nodes) => featureSourcePrimitive(model, node),
  [NodeType.SubModel]: () => {
    throw new Error('Sub-Modelle können noch nicht simuliert werden.')
  }
}

export const primitiveFactory = async (model: Model, node: Nodes) => {
  return simulationFactoryMap[node.type](model, node)
}
