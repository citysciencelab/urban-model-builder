import axios, { AxiosInstance, isAxiosError } from 'axios'
import _ from 'lodash'
import { DEFAULT_OGC_ENDPOINT } from './ogc-endpoints.js'

export type Feature = {
  id: number | string
  type: 'Feature'
  geometry?: { type: string; coordinates: any }
  properties: Record<string, any> | null
}

// numberMatched is only set when the source reports it; it is never guessed
// from the number of returned features (that would be the page size).
type FeaturesResponse = {
  numberReturned: number
  numberMatched?: number
  features: Feature[]
}

type Api = {
  id: string
  title: string
  description: string
}

type Collection = {
  id: string
  title: string
  name?: string
  description?: string
  itemCount?: number
  [key: string]: any
}

type Property = {
  type?: string
  title: string
  format?: string
  'x-ogc-role'?: string
}

type PropertyFilter = {
  operator?: string
  value: string
}

type FilterQuery = {
  limit?: number
  offset?: number
  skipGeometry?: boolean
  selectedProperties?: string[]
  properties?: string[]
  filter?: string
  propertyFilters?: Record<string, PropertyFilter>
  [key: string]: any
}

/** OGC API Features service or Web Feature Service. */
export type ServiceKind = 'oaf' | 'wfs'

// What a WFS advertises in its capabilities and GetFeature has to match.
type WfsInfo = { version: string; outputFormat: string; srsName?: string }

// OGC API Features Part 6 adds the `properties` (and `skipGeometry`) query parameters
const PROPERTY_SELECTION_CONFORMANCE = 'http://www.opengis.net/spec/ogcapi-features-6/0.0/conf/properties'

/**
 * Client for one OGC endpoint. Multi API endpoints (like the Hamburg Urban Data Platform) serve their collections
 * below an api id, single API endpoints from the root. A single API endpoint may also be a WFS, which is detected
 * from its answers the first time it is used.
 */
export class OgcApiFeaturesClient {
  client: AxiosInstance
  readonly baseUrl: string

  private propertiesSchemaCache = new Map<string, Promise<Record<string, Property>>>()
  private conformanceCache = new Map<string, Promise<string[]>>()
  // apis whose server does not offer queryables
  private apisWithoutQueryables = new Set<string>()
  private serviceKindRequest: Promise<{ kind: ServiceKind; collections?: Collection[] }> | null = null
  private wfsInfo: WfsInfo | null = null

  constructor(baseURL: string = DEFAULT_OGC_ENDPOINT.baseUrl) {
    this.baseUrl = baseURL
    this.client = axios.create({
      headers: {
        Accept: 'application/json'
      }
    })
    // the API answers errors with application/problem+json, surface its detail instead of the generic axios message
    this.client.interceptors.response.use(undefined, (error) => {
      const detail = isAxiosError(error) ? error.response?.data?.detail : undefined
      if (typeof detail === 'string') {
        error.message = `OGC API Features: ${detail}`
      }
      return Promise.reject(error)
    })
  }

  async getApis(): Promise<Api[]> {
    const response = await this.client.get(`${this.baseUrl.replace(/\/$/, '')}/`)
    return (response.data.apis || []).map((api: any) => ({
      id: api.id,
      title: api.title || api.name || api.id,
      description: api.description || ''
    }))
  }

  async getCollections(apiId: string): Promise<Collection[]> {
    if (!apiId) {
      const { kind, collections } = await this.detectServiceKind()
      if (collections) {
        return collections
      }
      if (kind === 'wfs') {
        return this.getWfsFeatureTypes()
      }
    }
    return this.getOafCollections(apiId)
  }

  /** Whether the endpoint (or the api below it) is an OGC API Features service or a WFS. */
  async getServiceKind(apiId: string): Promise<ServiceKind> {
    // only single API endpoints can be a WFS
    return apiId ? 'oaf' : (await this.detectServiceKind()).kind
  }

  async fetchFeatures(apiId: string, collectionId: string, query: FilterQuery = {}): Promise<FeaturesResponse> {
    if (!collectionId || collectionId === 'undefined') {
      throw new Error('Select a collection before requesting features.')
    }
    const data =
      (await this.getServiceKind(apiId)) === 'wfs'
        ? await this.fetchWfsFeatures(collectionId, query)
        : await this.fetchOafFeatures(apiId, collectionId, query)

    data.numberReturned ??= data.features?.length ?? 0
    data.features = (data.features || []).map((feature: any) => {
      if (query.skipGeometry) {
        delete feature.geometry
      }
      if (feature.properties === null) {
        delete feature.properties
      }
      return feature
    })
    return data
  }

  async getQueryableProperties(apiId: string, collectionId: string): Promise<Record<string, Property>> {
    // the same properties as the form offers; queryables are one of their sources
    return this.getPropertiesSchema(apiId, collectionId)
  }

  async getPropertiesSchema(apiId: string, collectionId: string): Promise<Record<string, Property>> {
    const cacheKey = `${apiId}/${collectionId}`
    if (!this.propertiesSchemaCache.has(cacheKey)) {
      const request = this.fetchPropertiesSchema(apiId, collectionId)
      // do not cache failed requests
      request.catch(() => this.propertiesSchemaCache.delete(cacheKey))
      this.propertiesSchemaCache.set(cacheKey, request)
    }
    return this.propertiesSchemaCache.get(cacheKey)!
  }

  private async fetchPropertiesSchema(apiId: string, collectionId: string): Promise<Record<string, Property>> {
    if ((await this.getServiceKind(apiId)) === 'wfs') {
      return this.inferPropertiesSchema(apiId, collectionId)
    }
    // The collection itself first: Core servers often list its properties there (e.g. pg_featureserv). Otherwise
    // the queryables (Part 3, optional), which also mark the geometry property strict servers want named in
    // property selections (e.g. the Urban Data Platform Hamburg). As a last resort a sample feature.
    return (
      (await this.getCollectionMetadataProperties(apiId, collectionId)) ??
      (await this.getQueryablesIfOffered(apiId, collectionId)) ??
      this.inferPropertiesSchema(apiId, collectionId)
    )
  }

  /**
   * Queryables, or null if the server does not offer them. Any failure counts as not offered: some servers send
   * their 404 without CORS headers, so in the browser it arrives as a network error without a status. Queryables
   * that are not offered are not requested again for the api.
   */
  private async getQueryablesIfOffered(
    apiId: string,
    collectionId: string
  ): Promise<Record<string, Property> | null> {
    if (this.apisWithoutQueryables.has(apiId)) {
      return null
    }
    try {
      const response = await this.client.get(
        this.url(`${this.collectionsPath(apiId)}/${encodeURIComponent(collectionId)}/queryables`),
        { headers: { Accept: 'application/schema+json, application/problem+json;q=0.9' } }
      )
      return response.data?.properties ?? null
    } catch (error) {
      // server errors may be temporary, everything else means the queryables are not offered
      const status = isAxiosError(error) ? error.response?.status : undefined
      if (status === undefined || status < 500) {
        this.apisWithoutQueryables.add(apiId)
      }
      return null
    }
  }

  /** Property list some servers include in the collection metadata: `properties: [{ name, type }]`. */
  private async getCollectionMetadataProperties(
    apiId: string,
    collectionId: string
  ): Promise<Record<string, Property> | null> {
    try {
      const response = await this.client.get(
        this.url(`${this.collectionsPath(apiId)}/${encodeURIComponent(collectionId)}`)
      )
      const properties = response.data?.properties
      if (!Array.isArray(properties) || properties.length === 0) {
        return null
      }
      return Object.fromEntries(
        properties
          .filter((property: any) => typeof property?.name === 'string')
          .map((property: any) => [
            property.name,
            { type: property.type || 'string', title: property.title || property.name }
          ])
      )
    } catch {
      return null
    }
  }

  private async inferPropertiesSchema(apiId: string, collectionId: string): Promise<Record<string, Property>> {
    // requested directly: fetchFeatures would wait for the properties schema that is being inferred here
    const sample =
      (await this.getServiceKind(apiId)) === 'wfs'
        ? await this.fetchWfsFeatures(collectionId, { limit: 1 })
        : (
            await this.client.get<FeaturesResponse>(
              this.url(`${this.collectionsPath(apiId)}/${encodeURIComponent(collectionId)}/items`),
              { params: { limit: 1 }, headers: { Accept: 'application/geo+json, application/problem+json;q=0.9' } }
            )
          ).data
    return Object.fromEntries(
      Object.entries(sample.features?.[0]?.properties || {}).map(([id, value]) => [
        id,
        {
          type: Number.isInteger(value) ? 'integer' : typeof value === 'number' ? 'number' : typeof value,
          title: id
        }
      ])
    )
  }

  private async getOafCollections(apiId: string): Promise<Collection[]> {
    const response = await this.client.get(this.url(this.collectionsPath(apiId)))
    return (response.data.collections || []).map((collection: any) => ({
      ...collection,
      title: collection.title || collection.name || collection.id
    }))
  }

  private async fetchOafFeatures(apiId: string, collectionId: string, query: FilterQuery) {
    const [propertiesSchema, supportsPropertySelection] = await Promise.all([
      this.getPropertiesSchema(apiId, collectionId),
      this.supportsPropertySelection(apiId)
    ])
    const response = await this.client.get<FeaturesResponse>(
      this.url(`${this.collectionsPath(apiId)}/${encodeURIComponent(collectionId)}/items`),
      {
        params: this.serializeFeatureQuery(query, propertiesSchema, supportsPropertySelection),
        headers: {
          Accept: 'application/geo+json, application/problem+json;q=0.9'
        }
      }
    )
    const selectedProperties = this.getSelectedProperties(query, propertiesSchema)
    const data = response.data
    // servers without property selection return all properties
    if (selectedProperties.length > 0) {
      for (const feature of data.features || []) {
        if (feature.properties) {
          feature.properties = _.pick(feature.properties, selectedProperties)
        }
      }
    }
    return data
  }

  /**
   * Single API endpoints answer the collections request; a WFS normally rejects it and is recognized by its
   * capabilities instead. The collections of the probe are kept so they are not requested twice.
   */
  private detectServiceKind() {
    if (!this.serviceKindRequest) {
      this.serviceKindRequest = this.probeServiceKind()
      // do not cache failed requests
      this.serviceKindRequest.catch(() => (this.serviceKindRequest = null))
    }
    return this.serviceKindRequest
  }

  private async probeServiceKind(): Promise<{ kind: ServiceKind; collections?: Collection[] }> {
    let oafError: unknown
    try {
      return { kind: 'oaf', collections: await this.getOafCollections('') }
    } catch (error) {
      oafError = error
    }
    try {
      await this.getWfsFeatureTypes()
      return { kind: 'wfs' }
    } catch {
      // neither OGC API Features nor WFS, report the original problem
      throw oafError
    }
  }

  private async getWfsFeatureTypes(): Promise<Collection[]> {
    const response = await this.client.get(this.url(''), {
      params: { service: 'WFS', request: 'GetCapabilities' },
      headers: { Accept: 'application/xml,text/xml' },
      responseType: 'text'
    })
    const capabilities = String(response.data)
    const collections = parseWfsFeatureTypes(capabilities)
    if (!collections.length) {
      throw new Error('No OGC API Features collections or WFS feature types were found.')
    }
    this.wfsInfo = parseWfsInfo(capabilities)
    return collections
  }

  private async fetchWfsFeatures(collectionId: string, query: FilterQuery): Promise<FeaturesResponse> {
    if (!this.wfsInfo) {
      await this.getWfsFeatureTypes()
    }
    const info = this.wfsInfo!
    const { limit, offset, properties, propertyFilters = {}, filter, skipGeometry, selectedProperties, ...rest } = query
    const cqlFilter = [
      filter && `(${filter})`,
      ...Object.entries(propertyFilters).map(([key, item]) => `${key} ${item.operator || '='} ${item.value}`)
    ]
      .filter(Boolean)
      .join(' AND ')
    // WFS 1.x names the type and page size differently.
    const legacy = info.version.startsWith('1.')
    const response = await this.client.get(this.url(''), {
      params: _.omitBy(
        {
          service: 'WFS',
          version: info.version,
          request: 'GetFeature',
          [legacy ? 'typeName' : 'typeNames']: collectionId,
          outputFormat: info.outputFormat,
          srsName: info.srsName,
          [legacy ? 'maxFeatures' : 'count']: limit,
          // Only sent when paging, since not every WFS implements it.
          startIndex: offset || undefined,
          propertyName: properties?.length ? properties.join(',') : undefined,
          cql_filter: cqlFilter || undefined,
          ...rest
        },
        (value) => value === undefined || value === null || value === ''
      ),
      headers: { Accept: `${info.outputFormat},application/json` }
    })
    if (typeof response.data === 'string') {
      const reason = response.data.match(/<(?:\w+:)?ExceptionText>([\s\S]*?)</i)?.[1]?.trim()
      throw new Error(`The WFS did not return GeoJSON${reason ? `: ${reason}` : '.'}`)
    }
    const data = response.data as FeaturesResponse & { totalFeatures?: number }
    // GeoServer's WFS GeoJSON reports the total as totalFeatures.
    if (data.numberMatched == null && typeof data.totalFeatures === 'number') {
      data.numberMatched = data.totalFeatures
    }
    return data
  }

  private async supportsPropertySelection(apiId: string) {
    if (!this.conformanceCache.has(apiId)) {
      const request = this.client
        .get(this.url(apiId ? `${apiId}/conformance` : 'conformance'))
        .then((response) => (response.data.conformsTo as string[]) || [])
        // without conformance information only core parameters are sent
        .catch(() => [])
      this.conformanceCache.set(apiId, request)
    }
    const conformsTo = await this.conformanceCache.get(apiId)!
    return conformsTo.includes(PROPERTY_SELECTION_CONFORMANCE)
  }

  /**
   * Single API endpoints serve their collections from the root, multi API endpoints below the api id
   */
  private collectionsPath(apiId: string) {
    return apiId ? `${apiId}/collections` : 'collections'
  }

  /** Absolute URL of a path below the base URL, keeping query parameters of the base URL (e.g. of a WFS). */
  private url(path: string) {
    if (!path) {
      // the endpoint itself, e.g. the WFS capabilities; some servers reject an added trailing slash
      return this.baseUrl
    }
    const url = new URL(this.baseUrl)
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${path}`
    return url.toString()
  }

  // drop properties that no longer exist in the collection (e.g. renamed geometry properties of older nodes)
  private getSelectedProperties(query: FilterQuery, propertiesSchema: Record<string, Property>) {
    return (query.properties ?? []).filter(
      (key) => key in propertiesSchema && !isGeometryProperty(propertiesSchema[key])
    )
  }

  /**
   * Servers may reject unknown query parameters and property names with 400, so only supported parameters are sent.
   * With property selection the geometry is treated as a regular property and has to be requested explicitly.
   */
  private serializeFeatureQuery(
    query: FilterQuery,
    propertiesSchema: Record<string, Property>,
    supportsPropertySelection: boolean
  ) {
    const { propertyFilters = {}, filter, limit, offset, skipGeometry } = query
    // offset is not part of OGC API Features Core and rejected by some servers, so it is only sent when needed
    const rest: Record<string, any> = { limit, offset: offset ? offset : undefined }
    const propertyQueryParams: Record<string, any> = {}
    let filtersFromProperties = ''

    for (const [key, filter] of Object.entries(propertyFilters)) {
      if (!(key in propertiesSchema) || isGeometryProperty(propertiesSchema[key])) {
        continue
      }
      if (!filter.operator || filter.operator === '=') {
        propertyQueryParams[key] = filter.value
      } else {
        const subFilter = `${key} ${filter.operator} ${filter.value}`
        if (filtersFromProperties) {
          filtersFromProperties += ` AND ${subFilter}`
        } else {
          filtersFromProperties += subFilter
        }
      }
    }

    if (supportsPropertySelection) {
      const selectedProperties = this.getSelectedProperties(query, propertiesSchema)
      if (selectedProperties.length > 0) {
        if (!skipGeometry) {
          selectedProperties.push(...getGeometryPropertyNames(propertiesSchema))
        }
        rest.properties = selectedProperties.join(',')
      }
      if (skipGeometry) {
        rest.skipGeometry = true
      }
    }

    if (filter && filtersFromProperties) {
      rest.filter = `(${filter}) AND ${filtersFromProperties}`
    } else if (filter) {
      rest.filter = filter
    } else if (filtersFromProperties) {
      rest.filter = filtersFromProperties
    }

    return _.omitBy(
      { ...propertyQueryParams, ...rest },
      (value) => value === undefined || value === null || value === ''
    )
  }
}

export function isGeometryProperty(property: Property) {
  return property['x-ogc-role'] === 'primary-geometry' || !!property.format?.startsWith('geometry-')
}

function getGeometryPropertyNames(propertiesSchema: Record<string, Property>) {
  const geometryProperties = Object.entries(propertiesSchema).filter(([, property]) =>
    isGeometryProperty(property)
  )
  const primaryGeometry = geometryProperties.find(
    ([, property]) => property['x-ogc-role'] === 'primary-geometry'
  )
  return primaryGeometry ? [primaryGeometry[0]] : geometryProperties.map(([key]) => key)
}

function parseWfsFeatureTypes(xml: string): Collection[] {
  const blocks = xml.match(/<(?:\w+:)?FeatureType\b[\s\S]*?<\/(?:\w+:)?FeatureType>/gi) || []
  return blocks.flatMap((block) => {
    // Elements may carry attributes, e.g. <Name xmlns:de.hh.up="...">.
    const id = block.match(/<(?:\w+:)?Name\b[^>]*>(?:<!\[CDATA\[)?([^<\]]+)/i)?.[1]?.trim()
    if (!id) return []
    const title = block.match(/<(?:\w+:)?Title\b[^>]*>(?:<!\[CDATA\[)?([^<\]]+)/i)?.[1]?.trim()
    return [{ id, title: title || id }]
  })
}

/** Version, a GeoJSON output format and a longitude/latitude CRS, as advertised. */
function parseWfsInfo(xml: string): WfsInfo {
  const version = xml.match(/<(?:\w+:)?WFS_Capabilities\b[^>]*\bversion="([^"]+)"/i)?.[1] ?? '2.0.0'
  const formats = [...xml.matchAll(/<(?:\w+:)?(?:Value|Format)\b[^>]*>([^<]*json[^<]*)</gi)].map((match) =>
    match[1].trim()
  )
  const outputFormat =
    ['application/geo+json', 'application/json'].find((format) => formats.includes(format)) ??
    formats[0] ??
    'application/json'
  // GeoJSON is longitude/latitude; without this many WFS answer in a
  // projected CRS (e.g. EPSG:25832). The short EPSG:4326 form keeps x = lon.
  const srsName = /EPSG:{1,2}4326\b|CRS84/i.test(xml) ? 'EPSG:4326' : undefined
  return { version, outputFormat, srsName }
}
