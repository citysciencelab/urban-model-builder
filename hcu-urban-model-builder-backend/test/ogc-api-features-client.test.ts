import assert from 'node:assert/strict'
import type { InternalAxiosRequestConfig } from 'axios'
import { OgcApiFeaturesClient, type Feature } from '../src/shared/simulation-adapter/ogc-api-features-client.js'
import {
  DEFAULT_OGC_ENDPOINT,
  normalizeOgcSourceUrl,
  resolveFeatureSource
} from '../src/shared/simulation-adapter/ogc-endpoints.js'
import { COORDINATES_KEY, featureCoordinates, transformFeatures } from '../src/shared/simulation-adapter/utils.js'
import { primitiveFactory } from '../src/shared/simulation-adapter/primitive-factory.js'
import { NodeType, type Nodes } from '../src/services/nodes/nodes.shared.js'
import { Model } from 'simulation'

const ok = (config: InternalAxiosRequestConfig, data: any) => ({
  data,
  status: 200,
  statusText: 'OK',
  headers: {},
  config
})
const notFound = () => Promise.reject(Object.assign(new Error('Not Found'), { isAxiosError: true, response: { status: 404 } }))

describe('OGC feature sources', () => {
  it('normalizes source URLs typed by the user', () => {
    assert.equal(normalizeOgcSourceUrl(' https://oaf.comaps.eu/collections/ '), 'https://oaf.comaps.eu')
    assert.equal(
      normalizeOgcSourceUrl('https://geodienste.hamburg.de/HH_WFS?SERVICE=WFS&REQUEST=GetCapabilities&map=x#top'),
      'https://geodienste.hamburg.de/HH_WFS?map=x'
    )
  })

  it('resolves a custom source URL before the configured endpoints', () => {
    const endpoints = [{ id: 'other', name: 'Other', baseUrl: 'https://other.example', isDefault: true }]
    const { endpoint, apiId } = resolveFeatureSource(
      { sourceUrl: 'https://oaf.comaps.eu/collections', apiId: 'ignored' },
      endpoints
    )
    assert.equal(endpoint.baseUrl, 'https://oaf.comaps.eu')
    assert.equal(apiId, '')
    assert.equal(resolveFeatureSource({ apiId: 'x' }, endpoints).endpoint.id, 'other')
  })

  it('uses the default endpoint for nodes without endpoint information', () => {
    const { endpoint, apiId } = resolveFeatureSource({ apiId: 'baumkataster' }, null)
    assert.equal(endpoint, DEFAULT_OGC_ENDPOINT)
    assert.equal(apiId, 'baumkataster')
  })
})

describe('OGC layer configuration', () => {
  it('does not request features while the collection is still being selected', async () => {
    const primitive = await primitiveFactory(new Model(), {
      type: NodeType.OgcApiFeatures,
      name: 'Unconfigured layer',
      data: { sourceUrl: 'https://oaf.comaps.eu' }
    } as Nodes)
    assert.ok(primitive)
  })

  it('rejects a missing collection before making any HTTP request', async () => {
    const client = new OgcApiFeaturesClient('https://oaf.comaps.eu')
    client.client.defaults.adapter = async () => {
      throw new Error('Unexpected HTTP request')
    }
    await assert.rejects(client.fetchFeatures('', undefined as any), /Select a collection/)
  })

  it('keeps skipGeometry local for servers without property selection', async () => {
    const client = new OgcApiFeaturesClient('https://oaf.comaps.eu')
    client.client.defaults.adapter = async (config) => {
      if (config.url?.endsWith('/conformance')) return ok(config, { conformsTo: [] })
      if (config.url?.endsWith('/collections')) return ok(config, { collections: [{ id: 'public.aa_ubahn' }] })
      if (config.url?.endsWith('/collections/public.aa_ubahn')) {
        return ok(config, { id: 'public.aa_ubahn', properties: [{ name: 'name', type: 'string' }] })
      }
      assert.equal(config.url, 'https://oaf.comaps.eu/collections/public.aa_ubahn/items')
      assert.equal(config.params.limit, 1000)
      assert.equal('offset' in config.params, false)
      assert.equal('skipGeometry' in config.params, false)
      return ok(config, {
        features: [{ type: 'Feature', id: 1, geometry: { type: 'Point', coordinates: [10, 53] }, properties: {} }]
      })
    }
    const response = await client.fetchFeatures('', 'public.aa_ubahn', { limit: 1000, offset: 0, skipGeometry: true })
    assert.equal(response.features[0].geometry, undefined)
  })

  it('infers the properties from a sample feature without schema and queryables', async () => {
    const client = new OgcApiFeaturesClient('https://oaf.comaps.eu')
    client.client.defaults.adapter = async (config) => {
      if (config.url?.endsWith('/schema') || config.url?.endsWith('/queryables')) return notFound()
      if (config.url?.endsWith('/conformance')) return ok(config, { conformsTo: [] })
      if (config.url?.endsWith('/collections')) return ok(config, { collections: [{ id: 'trees' }] })
      return ok(config, { features: [{ type: 'Feature', id: 1, properties: { name: 'oak', height: 12.5, age: 40 } }] })
    }
    const schema = await client.getPropertiesSchema('', 'trees')
    assert.deepEqual(
      Object.fromEntries(Object.entries(schema).map(([key, property]) => [key, property.type])),
      { name: 'string', height: 'number', age: 'integer' }
    )
  })
})

describe('OGC servers without schema and queryables', () => {
  // Like oaf.comaps.eu (pg_featureserv behind nginx): the 404 of the optional endpoints has no CORS header,
  // so the browser reports a network error without a response.
  const corsBlocked = () => Promise.reject(Object.assign(new Error('Network Error'), { isAxiosError: true }))

  it('takes the properties from the collection without requesting schema or queryables', async () => {
    const client = new OgcApiFeaturesClient('https://oaf.comaps.eu')
    const requested: string[] = []
    client.client.defaults.adapter = async (config) => {
      requested.push(config.url!)
      if (config.url?.endsWith('/schema') || config.url?.endsWith('/queryables')) return corsBlocked()
      if (config.url?.endsWith('/collections')) return ok(config, { collections: [{ id: 'public.kh_s_u_bahn_only' }] })
      if (config.url?.endsWith('/collections/public.kh_s_u_bahn_only')) {
        return ok(config, {
          id: 'public.kh_s_u_bahn_only',
          properties: [
            { name: 'id', type: 'number' },
            { name: 'supplier', type: 'string' }
          ]
        })
      }
      throw new Error(`Unexpected request ${config.url}`)
    }

    const schema = await client.getPropertiesSchema('', 'public.kh_s_u_bahn_only')
    assert.deepEqual(Object.keys(schema), ['id', 'supplier'])
    assert.equal(schema.supplier.type, 'string')

    // the filter builder offers the same properties
    const queryables = await client.getQueryableProperties('', 'public.kh_s_u_bahn_only')
    assert.deepEqual(Object.keys(queryables), ['id', 'supplier'])

    assert.deepEqual(
      requested.filter((url) => /\/(schema|queryables)$/.test(url)),
      []
    )
  })

  it('asks for queryables only once per api when the server does not offer them', async () => {
    const client = new OgcApiFeaturesClient('https://oaf.comaps.eu')
    const requested: string[] = []
    client.client.defaults.adapter = async (config) => {
      requested.push(config.url!)
      if (config.url?.endsWith('/queryables')) return corsBlocked()
      if (config.url?.endsWith('/collections')) return ok(config, { collections: [{ id: 'a' }, { id: 'b' }] })
      if (config.url?.endsWith('/items')) {
        return ok(config, { features: [{ type: 'Feature', id: 1, properties: { name: 'x' } }] })
      }
      return ok(config, { id: 'a' })
    }
    assert.deepEqual(Object.keys(await client.getPropertiesSchema('', 'a')), ['name'])
    assert.deepEqual(Object.keys(await client.getPropertiesSchema('', 'b')), ['name'])
    assert.equal(requested.filter((url) => url.endsWith('/queryables')).length, 1)
  })
})

describe('Strict OGC servers (Urban Data Platform Hamburg)', () => {
  it('uses the queryables, which name the geometry property, when the collection lists no properties', async () => {
    const client = new OgcApiFeaturesClient(DEFAULT_OGC_ENDPOINT.baseUrl)
    const requests: any[] = []
    client.client.defaults.adapter = async (config) => {
      if (config.url?.endsWith('/schema')) throw new Error('schema must not be requested')
      if (config.url?.endsWith('/queryables')) {
        return ok(config, {
          properties: {
            name: { type: 'string', title: 'Name' },
            geom: { format: 'geometry-multipoint', 'x-ogc-role': 'primary-geometry' }
          }
        })
      }
      if (config.url?.endsWith('/conformance')) {
        return ok(config, { conformsTo: ['http://www.opengis.net/spec/ogcapi-features-6/0.0/conf/properties'] })
      }
      if (config.url?.endsWith('/items')) {
        requests.push(config.params)
        return ok(config, { features: [] })
      }
      return ok(config, { id: 'forschungseinrichtungen' })
    }
    await client.fetchFeatures('hochschulen', 'forschungseinrichtungen', { properties: ['name'], skipGeometry: false })
    assert.equal(requests[0].properties, 'name,geom')
  })
})

describe('OGC layer outputs', () => {
  const features = [
    { type: 'Feature', id: 1, geometry: { type: 'Point', coordinates: [10, 53] }, properties: { name: 'a' } },
    {
      type: 'Feature',
      id: 2,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [4, 0],
            [4, 2],
            [0, 2],
            [0, 0]
          ]
        ]
      },
      properties: { name: 'b' }
    },
    {
      type: 'Feature',
      id: 3,
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [1, 1],
          [3, 5]
        ]
      },
      properties: { name: 'c' }
    }
  ] as Feature[]

  it('turns every geometry into one [x, y] pair', () => {
    assert.deepEqual(features.map(featureCoordinates), [
      [10, 53],
      [2, 1],
      [2, 3]
    ])
    assert.equal(featureCoordinates({ type: 'Feature', id: 4, properties: {} }), undefined)
  })

  it('outputs coordinates as a vector of [x, y] vectors, optionally keyed', () => {
    assert.equal(transformFeatures(features, undefined, [COORDINATES_KEY]), '{{10,53},{2,1},{2,3}}')
    assert.equal(transformFeatures(features, 'name', [COORDINATES_KEY]), '{"a":{10,53},"b":{2,1},"c":{2,3}}')
  })

  const withMockedFeatures = async (response: any, run: () => Promise<void>) => {
    const original = OgcApiFeaturesClient.prototype.fetchFeatures
    OgcApiFeaturesClient.prototype.fetchFeatures = async () => response
    try {
      await run()
    } finally {
      OgcApiFeaturesClient.prototype.fetchFeatures = original
    }
  }

  it('outputs the number of matching features when count is enabled', async () => {
    await withMockedFeatures({ numberReturned: 3, numberMatched: 42, features }, async () => {
      const primitive = await primitiveFactory(new Model(), {
        type: NodeType.OgcApiFeatures,
        name: 'Count',
        data: { sourceUrl: 'https://oaf.comaps.eu', collectionId: 'trees', dataTransform: { count: true } }
      } as Nodes)
      assert.equal((primitive as any).value, '42')
    })
  })

  it('counts the fetched features when the source reports no total', async () => {
    await withMockedFeatures({ numberReturned: 3, features }, async () => {
      const primitive = await primitiveFactory(new Model(), {
        type: NodeType.OgcApiFeatures,
        name: 'Count',
        data: { apiId: 'baumkataster', collectionId: 'trees', dataTransform: { count: true } }
      } as Nodes)
      assert.equal((primitive as any).value, '3')
    })
  })

  it('does not report a page size as the number of matching features', async () => {
    const client = new OgcApiFeaturesClient('https://oaf.comaps.eu')
    client.client.defaults.adapter = async (config) => {
      if (config.url?.endsWith('/conformance')) return ok(config, { conformsTo: [] })

      if (config.url?.endsWith('/collections')) return ok(config, { collections: [{ id: 'trees' }] })
      return ok(config, { features: features.slice(0, 2) })
    }
    const response = await client.fetchFeatures('', 'trees', { limit: 2 })
    assert.equal(response.numberReturned, 2)
    assert.equal(response.numberMatched, undefined)
  })
})

describe('WFS sources', () => {
  // Shaped like the deegree capabilities of geodienste.hamburg.de.
  const capabilities = `<?xml version='1.0' encoding='UTF-8'?>
<WFS_Capabilities version="2.0.0" xmlns="http://www.opengis.net/wfs/2.0" xmlns:ows="http://www.opengis.net/ows/1.1">
  <ows:OperationsMetadata><ows:Operation name="GetFeature">
    <ows:Parameter name="outputFormat"><ows:AllowedValues>
      <ows:Value>application/gml+xml; version=3.2</ows:Value>
      <ows:Value>application/geo+json</ows:Value>
    </ows:AllowedValues></ows:Parameter>
  </ows:Operation></ows:OperationsMetadata>
  <FeatureTypeList><FeatureType>
    <Name xmlns:de.hh.up="https://registry.gdi-de.org/id/de.hh.up">de.hh.up:stadtrad_stationen</Name>
    <Title>StadtRAD-Stationen Hamburg</Title>
    <DefaultCRS>EPSG:25832</DefaultCRS>
    <OtherCRS>EPSG:4326</OtherCRS>
  </FeatureType></FeatureTypeList>
</WFS_Capabilities>`

  const url = 'https://geodienste.hamburg.de/HH_WFS_Stadtrad'

  it('detects a WFS without OAF collections and requests GeoJSON in longitude/latitude', async () => {
    const client = new OgcApiFeaturesClient(url)
    const requests: any[] = []
    client.client.defaults.adapter = async (config) => {
      if (config.url?.endsWith('/collections')) return notFound()
      // the capabilities and features are requested from the endpoint itself, without a trailing slash
      assert.equal(config.url, url)
      requests.push(config.params)
      if (config.params.request === 'GetCapabilities') return ok(config, capabilities)
      return ok(config, { type: 'FeatureCollection', features: [] })
    }

    assert.deepEqual(await client.getCollections(''), [
      { id: 'de.hh.up:stadtrad_stationen', title: 'StadtRAD-Stationen Hamburg' }
    ])
    assert.equal(await client.getServiceKind(''), 'wfs')

    await client.fetchFeatures('', 'de.hh.up:stadtrad_stationen', { limit: 1000, offset: 0 })
    const getFeature = requests.at(-1)
    assert.equal(getFeature.typeNames, 'de.hh.up:stadtrad_stationen')
    assert.equal(getFeature.outputFormat, 'application/geo+json')
    assert.equal(getFeature.srsName, 'EPSG:4326')
    assert.equal(getFeature.count, 1000)
    assert.equal(getFeature.startIndex, undefined)
  })

  it('reports the WFS exception when no GeoJSON comes back', async () => {
    const client = new OgcApiFeaturesClient(url)
    client.client.defaults.adapter = async (config) => {
      if (config.url?.endsWith('/collections')) return Promise.reject(new Error('Not Found'))
      const data =
        config.params.request === 'GetCapabilities'
          ? capabilities
          : '<ows:ExceptionReport><ows:Exception><ows:ExceptionText>Unknown type</ows:ExceptionText></ows:Exception></ows:ExceptionReport>'
      return ok(config, data)
    }
    await assert.rejects(client.fetchFeatures('', 'nope'), /did not return GeoJSON: Unknown type/)
  })

  it('never treats the api of a multi API endpoint as a WFS', async () => {
    const client = new OgcApiFeaturesClient(DEFAULT_OGC_ENDPOINT.baseUrl)
    client.client.defaults.adapter = async () => {
      throw new Error('Unexpected HTTP request')
    }
    assert.equal(await client.getServiceKind('baumkataster'), 'oaf')
  })
})
