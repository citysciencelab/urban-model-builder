import { Feature } from './ogc-api-features-client.js'
import _ from 'lodash'

export const GEOMETRY_KEY = '__geometry__'
export const COORDINATES_KEY = '__coordinates__'

export function transformFeatures(features: Feature[], key?: string, value?: string[], pretty = false) {
  const data = transformData(features, key, value)
  return toSimulationVectorString(data, pretty)
}

export function transformData(data: Feature[], keyProperty?: string, valueProperties?: string[]) {
  const valueTransformFunc = getValueTransformFunc(valueProperties)

  if (keyProperty && valueProperties) {
    return data.reduce(
      (acc, item) => {
        acc[item.properties![keyProperty]] = valueTransformFunc(item)
        return acc
      },
      {} as Record<string, any>
    )
  } else if (valueProperties && valueProperties.length > 0) {
    return data.map((item) => valueTransformFunc(item))
  }

  return data
}

function getValueTransformFunc(valueProperties?: string[]) {
  if (valueProperties && valueProperties.length === 1) {
    return (item: Feature) => getValueByKey(item, valueProperties[0])
  } else if (valueProperties && valueProperties.length > 1) {
    return (item: Feature) =>
      valueProperties.reduce(
        (acc, key) => {
          const val = getValueByKey(item, key)
          if (val !== undefined) {
            acc[key] = val
          }
          return acc
        },
        {} as Record<string, any>
      )
  }

  return (item: Feature) => item
}

function getValueByKey(feature: Feature, key: string) {
  if (key.startsWith('__numeric__:')) {
    return numericFeatureValues(feature)[key.slice('__numeric__:'.length)]
  }
  if (key === COORDINATES_KEY) {
    return featureCoordinates(feature)
  }
  return key === GEOMETRY_KEY ? feature.geometry : feature.properties?.[key]
}

/**
 * One [x, y] pair per feature: a point's own position, or the centre of the
 * bounding box of any other geometry, so every feature is one scatter point.
 */
export function featureCoordinates(feature: Feature): [number, number] | undefined {
  const positions: number[][] = []
  const visit = (value: any) => {
    if (!Array.isArray(value)) return
    if (typeof value[0] === 'number') positions.push(value)
    else value.forEach(visit)
  }
  const visitGeometry = (geometry: any) => {
    if (!geometry) return
    if (geometry.type === 'GeometryCollection') geometry.geometries?.forEach(visitGeometry)
    else visit(geometry.coordinates)
  }
  visitGeometry(feature.geometry)

  if (positions.length === 0) return undefined
  if (positions.length === 1) return [positions[0][0], positions[0][1]]
  const xs = positions.map((position) => position[0])
  const ys = positions.map((position) => position[1])
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
}

/** Flatten numeric properties and every coordinate ordinate without losing zeroes. */
export function numericFeatureValues(feature: Feature): Record<string, number> {
  const values: Record<string, number> = {}
  const visit = (value: any, path: string) => {
    if (typeof value === 'number' && Number.isFinite(value)) values[path] = value
    else if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      values[path] = Number(value)
    } else if (Array.isArray(value)) value.forEach((item, index) => visit(item, `${path}[${index}]`))
    else if (value && typeof value === 'object') {
      Object.entries(value).forEach(([key, item]) => visit(item, path ? `${path}.${key}` : key))
    }
  }
  visit(feature.properties, 'properties')
  visit(feature.geometry?.coordinates, 'coordinates')
  return values
}

export function toSimulationVectorString(json: any, pretty = false) {
  return JSON.stringify(json, null, pretty ? 2 : undefined)
    .replace(/\[/g, '{')
    .replace(/\]/g, '}')
}
