import axios, { AxiosInstance } from 'axios'

export type Feature = {
  id: number | string
  type: 'Feature'
  geometry?: { type: string; coordinates: any }
  properties: Record<string, any> | null
}

// numberMatched is only set when the source reports it; it is never guessed
// from the number of returned features (that would be the page size).
type FeaturesResponse = { numberReturned: number; numberMatched?: number; features: Feature[] }
type Api = { id: string; title: string; description: string }
type Collection = { id: string; title: string; itemCount?: number }
type Property = { type: string; title: string }
type PropertyFilter = { operator?: string; value: string }
type FilterQuery = {
  limit?: number
  offset?: number
  skipGeometry?: boolean
  properties?: string[]
  propertyFilters?: Record<string, PropertyFilter>
  [key: string]: any
}
export type ServiceKind = 'oaf' | 'wfs'
// What a WFS advertises in its capabilities and GetFeature has to match.
type WfsInfo = { version: string; outputFormat: string; srsName?: string }

/** Supports arbitrary OGC API Features and WFS endpoints. Plain identifiers
 * remain Hamburg UDP dataset ids for backwards compatibility. */
export class OgcApiFeaturesClient {
  client: AxiosInstance
  private serviceKinds = new Map<string, ServiceKind>()
  private wfsInfos = new Map<string, WfsInfo>()

  constructor() {
    this.client = axios.create({ headers: { Accept: 'application/json' } })
  }

  async getApis(): Promise<Api[]> {
    const response = await this.client.get('https://api.hamburg.de/datasets/v1/')
    return response.data.apis
  }

  async getCollections(source: string): Promise<Collection[]> {
    if (!this.isUrl(source)) {
      const response = await this.client.get(`${this.udpBase(source)}/collections`)
      return response.data.collections
    }
    const base = this.normalizeUrl(source)
    try {
      const response = await this.client.get(this.appendPath(base, 'collections'))
      if (Array.isArray(response.data?.collections)) {
        this.serviceKinds.set(base, 'oaf')
        return response.data.collections.map((item: any) => ({
          id: item.id, title: item.title || item.id, itemCount: item.itemCount
        }))
      }
    } catch {
      // WFS endpoints normally reject the OAF collections probe.
    }
    const response = await this.client.get(base, {
      params: { service: 'WFS', request: 'GetCapabilities' },
      headers: { Accept: 'application/xml,text/xml' }, responseType: 'text'
    })
    const capabilities = String(response.data)
    const collections = this.parseWfsFeatureTypes(capabilities)
    if (!collections.length) throw new Error('No OGC API Features collections or WFS feature types were found.')
    this.serviceKinds.set(base, 'wfs')
    this.wfsInfos.set(base, this.parseWfsInfo(capabilities))
    return collections
  }

  async fetchFeatures(source: string, collectionId: string, query: FilterQuery = {}): Promise<FeaturesResponse> {
    if (!source || !collectionId || collectionId === 'undefined') {
      throw new Error('Select a source URL and a collection before requesting features.')
    }
    const base = this.resolveBase(source)
    const kind = await this.getServiceKind(source)
    let response
    if (kind === 'wfs') {
      const { limit, offset, properties, propertyFilters = {}, filter, skipGeometry, ...rest } = query
      const cqlFilter = this.serializeCqlFilter(propertyFilters, filter)
      const info = this.wfsInfos.get(base)!
      // WFS 1.x names the type and page size differently.
      const legacy = info.version.startsWith('1.')
      response = await this.client.get(base, {
        params: {
          service: 'WFS', version: info.version, request: 'GetFeature',
          [legacy ? 'typeName' : 'typeNames']: collectionId,
          outputFormat: info.outputFormat, srsName: info.srsName,
          [legacy ? 'maxFeatures' : 'count']: limit,
          // Only sent when paging, since not every WFS implements it.
          startIndex: offset || undefined,
          propertyName: properties?.length ? properties.join(',') : undefined,
          cql_filter: cqlFilter || undefined, ...rest
        },
        headers: { Accept: `${info.outputFormat},application/json` }
      })
      if (typeof response.data === 'string') {
        const reason = response.data.match(/<(?:\w+:)?ExceptionText>([\s\S]*?)</i)?.[1]?.trim()
        throw new Error(`The WFS did not return GeoJSON${reason ? `: ${reason}` : '.'}`)
      }
    } else {
      response = await this.client.get(this.appendPath(base, `collections/${encodeURIComponent(collectionId)}/items`), {
        params: this.serializeFeatureQuery(query), headers: { Accept: 'application/geo+json' }
      })
    }
    const data = response.data as FeaturesResponse & { totalFeatures?: number }
    data.numberReturned ??= data.features?.length ?? 0
    // GeoServer's WFS GeoJSON reports the total as totalFeatures.
    if (data.numberMatched == null && typeof data.totalFeatures === 'number') {
      data.numberMatched = data.totalFeatures
    }
    data.features = (data.features || []).map((feature) => {
      if (query.skipGeometry) delete feature.geometry
      if (feature.properties === null) delete (feature as Partial<Feature>).properties
      return feature
    })
    return data
  }

  async getQueryableProperties(source: string, collectionId: string): Promise<Record<string, Property>> {
    if ((await this.getServiceKind(source)) === 'wfs') return this.getPropertiesSchema(source, collectionId)
    try {
      const response = await this.client.get(
        this.appendPath(this.resolveBase(source), `collections/${encodeURIComponent(collectionId)}/queryables`),
        { headers: { Accept: 'application/schema+json,application/json' } }
      )
      return response.data.properties || {}
    } catch {
      return this.getPropertiesSchema(source, collectionId)
    }
  }

  async getPropertiesSchema(source: string, collectionId: string): Promise<Record<string, Property>> {
    const base = this.resolveBase(source)
    if ((await this.getServiceKind(source)) === 'oaf') {
      try {
        const response = await this.client.get(this.appendPath(base, `collections/${encodeURIComponent(collectionId)}/schema`), {
          headers: { Accept: 'application/schema+json,application/json' }
        })
        if (response.data?.properties) return response.data.properties
      } catch {
        // Schema is optional; infer it from a sample feature below.
      }
    }
    const sample = await this.fetchFeatures(source, collectionId, { limit: 1, skipGeometry: true })
    return Object.fromEntries(Object.entries(sample.features[0]?.properties || {}).map(([id, value]) => [id, {
      type: Number.isInteger(value) ? 'integer' : typeof value === 'number' ? 'number' : typeof value,
      title: id
    }]))
  }

  /** Whether a source is an OGC API Features service or a WFS (detected once). */
  async getServiceKind(source: string): Promise<ServiceKind> {
    if (!this.isUrl(source)) return 'oaf'
    const base = this.normalizeUrl(source)
    if (!this.serviceKinds.has(base)) await this.getCollections(base)
    return this.serviceKinds.get(base)!
  }

  private resolveBase(source: string) { return this.isUrl(source) ? this.normalizeUrl(source) : this.udpBase(source) }
  private udpBase(apiId: string) { return `https://api.hamburg.de/datasets/v1/${apiId}` }
  private isUrl(value: string) { return /^https?:\/\//i.test(value) }

  private appendPath(base: string, path: string) {
    const url = new URL(base)
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${path}`
    return url.toString()
  }

  private normalizeUrl(value: string) {
    const url = new URL(value)
    url.hash = ''
    for (const key of ['request', 'service', 'version']) url.searchParams.delete(key)
    url.pathname = url.pathname.replace(/\/(collections|api)\/?$/i, '').replace(/\/$/, '')
    return url.toString().replace(/\?$/, '').replace(/\/$/, '')
  }

  private parseWfsFeatureTypes(xml: string): Collection[] {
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
  private parseWfsInfo(xml: string): WfsInfo {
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

  private serializeCqlFilter(filters: Record<string, PropertyFilter>, filter?: string) {
    const generated = Object.entries(filters).map(([key, item]) => `${key} ${item.operator || '='} ${item.value}`).join(' AND ')
    return [filter && `(${filter})`, generated].filter(Boolean).join(' AND ')
  }

  private serializeFeatureQuery(query: FilterQuery) {
    const { propertyFilters = {}, filter, properties, skipGeometry, ...rest } = query
    const params: Record<string, any> = {}
    const complex: string[] = []
    for (const [key, item] of Object.entries(propertyFilters)) {
      if (!item.operator || item.operator === '=') params[key] = item.value
      else complex.push(`${key} ${item.operator} ${item.value}`)
    }
    if (properties?.length) rest.properties = properties.join(',')
    const generated = complex.join(' AND ')
    if (filter && generated) rest.filter = `(${filter}) AND ${generated}`
    else if (filter || generated) rest.filter = filter || generated
    return { ...params, ...rest }
  }
}
