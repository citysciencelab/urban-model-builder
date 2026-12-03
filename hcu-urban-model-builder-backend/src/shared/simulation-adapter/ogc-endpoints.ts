export type OgcApiType = 'multi-api' | 'single-api' | 'unknown'

export type OgcEndpoint = {
  id: string
  name: string
  baseUrl: string
  isDefault: boolean
  apiType?: OgcApiType
}

export const DEFAULT_OGC_ENDPOINT: OgcEndpoint = {
  id: 'hamburg-api',
  name: 'Urban Data Platform Hamburg',
  baseUrl: 'https://api.hamburg.de/datasets/v1',
  isDefault: true,
  apiType: 'multi-api'
}

type OgcNodeEndpointData = {
  endpointId?: string
  baseUrl?: string
  apiType?: string
  sourceUrl?: string
  apiId?: string
}

/**
 * Resolves the endpoint of an OGC API Features node. A custom source URL entered on the node wins. Otherwise the
 * endpoint configured on the model version is used, or the endpoint copied to the node if it was removed from the
 * model version. Nodes without any endpoint information (created before endpoints were configurable or keeping the
 * preselected endpoint) use the default.
 */
export function resolveOgcEndpoint(
  nodeData: OgcNodeEndpointData,
  ogcEndpoints?: OgcEndpoint[] | null
): OgcEndpoint {
  if (nodeData.sourceUrl) {
    try {
      return customSourceEndpoint(nodeData.sourceUrl)
    } catch {
      // not a valid URL, fall through to the configured endpoint
    }
  }
  const endpoints = ogcEndpoints ?? []
  const configuredEndpoint =
    nodeData.endpointId && endpoints.find((endpoint) => endpoint.id === nodeData.endpointId)
  if (configuredEndpoint) {
    return configuredEndpoint
  }
  if (nodeData.baseUrl) {
    return {
      id: nodeData.endpointId ?? nodeData.baseUrl,
      name: nodeData.baseUrl,
      baseUrl: nodeData.baseUrl,
      isDefault: false,
      apiType: nodeData.apiType as OgcApiType | undefined
    }
  }
  return endpoints.find((endpoint) => endpoint.isDefault) ?? endpoints[0] ?? DEFAULT_OGC_ENDPOINT
}

export function isSingleApiEndpoint(endpoint: OgcEndpoint) {
  return endpoint.apiType === 'single-api'
}

/**
 * Endpoint and api id an OAF/ WFS node requests its features from: its configured endpoint or custom source URL.
 * Single API endpoints serve their collections from the root, so their api id is empty.
 */
export function resolveFeatureSource(
  nodeData: OgcNodeEndpointData,
  ogcEndpoints?: OgcEndpoint[] | null
): { endpoint: OgcEndpoint; apiId: string } {
  const endpoint = resolveOgcEndpoint(nodeData, ogcEndpoints)
  return { endpoint, apiId: isSingleApiEndpoint(endpoint) ? '' : nodeData.apiId || '' }
}

/**
 * Normalizes a source URL typed by the user into the base URL of an OGC API Features service or WFS: drops the
 * hash, the WFS request parameters and a trailing `/collections` or `/api` path segment.
 */
export function normalizeOgcSourceUrl(value: string) {
  const url = new URL(value.trim())
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) {
    if (['request', 'service', 'version'].includes(key.toLowerCase())) url.searchParams.delete(key)
  }
  url.pathname = url.pathname.replace(/\/(collections|api)\/?$/i, '').replace(/\/$/, '')
  return url.toString().replace(/\?$/, '').replace(/\/$/, '')
}

/** The endpoint used for a custom source URL entered on an OAF/ WFS node; its collections are served from the root. */
export function customSourceEndpoint(sourceUrl: string): OgcEndpoint {
  const baseUrl = normalizeOgcSourceUrl(sourceUrl)
  return { id: baseUrl, name: baseUrl, baseUrl, isDefault: false, apiType: 'single-api' }
}
