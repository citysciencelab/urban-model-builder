import type { Knex } from 'knex'

// node type 13 = UdpSources (removed), 11 = OgcApiFeatures
const UDP_SOURCES_NODE_TYPE = 13
const OGC_API_FEATURES_NODE_TYPE = 11

// The UDP sources primitive was a preset of the Urban Data Platform Hamburg. Its nodes become OAF/ WFS nodes that
// keep using the Hamburg API, whatever endpoints their model version configures.
export async function up(knex: Knex): Promise<void> {
  await knex('nodes')
    .where({ type: UDP_SOURCES_NODE_TYPE })
    .update({
      type: OGC_API_FEATURES_NODE_TYPE,
      data: knex.raw(`(coalesce(data, '{}'::jsonb) - 'sourceUrl') || ?::jsonb`, [
        JSON.stringify({
          endpointId: 'hamburg-api',
          baseUrl: 'https://api.hamburg.de/datasets/v1',
          apiType: 'multi-api'
        })
      ])
    })
}

// the converted nodes behave exactly like before, nothing to revert
export async function down(): Promise<void> {}
