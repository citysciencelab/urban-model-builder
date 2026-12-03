import type { Knex } from 'knex'

// Chart settings saved from the simulation results' chart editor, attached to
// a model version so every result of that version can use them:
// - output groups: named selections of output variables (by series name),
//   the output counterpart of scenarios for inputs;
// - charts: a named chart editor configuration (variables, data sources,
//   colors, chart type).
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('simulation_output_groups', (table) => {
    table.uuid('id').primary().defaultTo(knex.fn.uuid())
    table
      .uuid('modelsVersionsId')
      .notNullable()
      .references('id')
      .inTable('models_versions')
      .onDelete('CASCADE')
    table.uuid('createdBy').references('id').inTable('users').onDelete('SET NULL')
    table.string('name', 255).notNullable()
    table.jsonb('variables').notNullable().defaultTo('[]')
    table.timestamps(true, true, true)
    table.index(['modelsVersionsId'])
  })

  await knex.schema.createTable('simulation_charts', (table) => {
    table.uuid('id').primary().defaultTo(knex.fn.uuid())
    table
      .uuid('modelsVersionsId')
      .notNullable()
      .references('id')
      .inTable('models_versions')
      .onDelete('CASCADE')
    table.uuid('createdBy').references('id').inTable('users').onDelete('SET NULL')
    table.string('name', 255).notNullable()
    table.jsonb('config').notNullable()
    table.timestamps(true, true, true)
    table.index(['modelsVersionsId'])
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('simulation_charts')
  await knex.schema.dropTable('simulation_output_groups')
}
