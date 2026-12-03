import { Model } from '../hcu-urban-model-builder-backend/node_modules/simulation/src/api/Model.js'

// StadtRAD ABM test model: 36 bikes ride between 12 real StadtRAD stations
// (Urban Data Platform Hamburg) in 15-minute steps over one day, with a
// morning rush to Grindelallee and an evening rush to Reeperbahn. Meant for
// testing coordinate output over time (scatter chart / map with time slider).
//
// Run with Node.js; standard output contains the SQL transaction only:
//   node scripts/seed-stadtrad-abm.mjs | docker exec -i urban-model-builder-postgres-1 psql -U hcu_admin -d hcu_urban_model_builder
// Re-running updates the existing rows (upsert by fixed ids).

const STATION_COUNT = 12
const stationsUrl = 'https://api.hamburg.de/datasets/v1/stadtrad/collections/stadtrad_stationen/items'
const response = await fetch(`${stationsUrl}?f=json&limit=${STATION_COUNT}`)
if (!response.ok) throw new Error(`Stationsabfrage fehlgeschlagen: ${response.status}`)
const { features } = await response.json()
const coordinates = features.map(({ geometry }) => geometry?.coordinates)
if (coordinates.length !== STATION_COUNT || coordinates.some(pair =>
  !Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite)
)) throw new Error(`${STATION_COUNT} Stationspunkte erwartet`)

const settings = { timeUnits: 'Hours', timeStart: 0, timeLength: 24, timeStep: 0.25, algorithm: 'Euler' }
const source = {
  endpointId: 'hamburg-api', apiId: 'stadtrad', collectionId: 'stadtrad_stationen',
  query: { limit: STATION_COUNT }, dataTransform: { valueProperties: ['__coordinates__'] }
}
const population = {
  populationSize: 36, geoWidth: '180', geoHeight: '90', geoWrapAround: false, networkType: 'None',
  geoPlacementType: 'Custom Function',
  geoPlacementFunction: 'Select([Stationskoordinaten], (Self.Index() - 1) mod [Stationskoordinaten].Length() + 1)'
}
const ride = {
  trigger: 'Timeout', value: '0.25', repeat: true, recalculate: false,
  action: [
    'Stationen <- [Stationskoordinaten]',
    'Anzahl <- Stationen.Length()',
    'Stunde <- Unitless(Time()) mod 24',
    '# Zielwechsel stündlich, je Fahrrad um 0, 15, 30 oder 45 Minuten versetzt',
    'Fenster <- Floor(Unitless(Time()) + (Self.Index() mod 4) / 4)',
    '# Zwei von drei Rädern pendeln: morgens zur Grindelallee, abends zur Reeperbahn',
    'Pendler <- Self.Index() mod 3 > 0',
    'Ziel <- IfThenElse(Pendler and Stunde >= 7 and Stunde < 10, Min(6, Anzahl), IfThenElse(Pendler and Stunde >= 16 and Stunde < 19, Min(2, Anzahl), (Self.Index() * 5 + Fenster * 7) mod Anzahl + 1))',
    'Zielort <- Select(Stationen, Ziel)',
    '# Höchstens 0,03° je Viertelstunde, ohne über die Station hinauszufahren',
    'Self.MoveTowards(Zielort, Min(0.03, Self.Distance(Zielort)))'
  ].join('\n')
}
const positions = '[Fahrradflotte].FindAll().Map(x.Location())'
const atStation = index =>
  `[Fahrradflotte].FindAll().Filter(Distance(x.Location(), Select([Stationskoordinaten], ${index})) < 0.0005).Length()`

// Self-check with the station coordinates as a plain variable.
const simulation = new Model(settings)
const stations = simulation.Variable({
  name: 'Stationskoordinaten', value: '{' + coordinates.map(pair => '{' + pair.join(',') + '}').join(',') + '}'
})
const bike = simulation.Agent({ name: 'Fahrrad' })
const fleet = simulation.Population({ name: 'Fahrradflotte', ...population })
fleet.agentBase = bike
const rideAction = bike.Action({ name: 'Fahrt zur Zielstation', ...ride })
const locations = simulation.Variable({ name: 'Fahrradpositionen', value: positions })
const morningHub = simulation.Variable({ name: 'Räder an Grindelallee', value: atStation(6) })
const eveningHub = simulation.Variable({ name: 'Räder an Reeperbahn', value: atStation(2) })
simulation.Link(stations, fleet)
simulation.Link(stations, rideAction)
simulation.Link(fleet, locations)
for (const hub of [morningHub, eveningHub]) {
  simulation.Link(fleet, hub)
  simulation.Link(stations, hub)
}
const result = simulation.simulate()
const frames = result.series(locations)
const morning = result.series(morningHub)
const evening = result.series(eveningHub)
// 97 frames = 24 h in 15-minute steps; index 36 = 9:00, index 72 = 18:00.
if (frames.length !== 97 || frames[0].length !== 36 || morning[36] < 20 || evening[72] < 20) {
  throw new Error('Erwartet: 97 Zeitschritte, 36 Fahrräder, Pendlerspitzen morgens und abends')
}
console.error(`Simulation geprüft: 97 Zeitschritte, 36 Fahrräder, 9 Uhr ${morning[36]} an der Grindelallee, 18 Uhr ${evening[72]} an der Reeperbahn.`)

const id = number => `7ad00000-0000-4000-8000-${String(number).padStart(12, '0')}`
const quote = value => "'" + String(value).replaceAll("'", "''") + "'"
const json = value => quote(JSON.stringify(value)) + '::jsonb'
const MODEL = id(1)
const VERSION = id(2)
const description = 'Testmodell für räumliche Ausgaben über die Zeit: 36 Fahrräder fahren zwischen 12 StadtRAD-Stationen der Urban Data Platform Hamburg, mit Pendlerspitzen morgens und abends.'
const notes = 'Die Stationspunkte stammen aus der UDP (Quelle: Freie und Hansestadt Hamburg, BVM). Fahrten, Ziele und Pendlerspitzen sind Annahmen für den Visualisierungstest. Ausgabe "Fahrradpositionen" im Streudiagramm-Tab als Karte ansehen und mit dem Zeitregler durch die Viertelstunden gehen.'

// [number, type, name, description, data, x, y, width, height, parent, isOutput]
const nodes = [
  [3, 11, 'Stationskoordinaten', `Die ersten ${STATION_COUNT} StadtRAD-Stationen aus der UDP als Längen-/Breitengrad-Paare. Quelle: Freie und Hansestadt Hamburg, BVM.`, source, -40, -46, 262, 291],
  [4, 8, 'Fahrrad', 'Ein Fahrrad pro Agent.', {}, 300, 240, 320, 175],
  [5, 7, 'Fahrradflotte', '36 Fahrräder, zu Beginn je drei an jeder Station.', population, 350, 0, 220, 80],
  [6, 6, 'Fahrt zur Zielstation', 'Alle 15 Minuten fährt jedes Rad höchstens 0,03° auf seine Zielstation zu. Ziele wechseln stündlich; 7–10 Uhr fahren Pendler zur Grindelallee, 16–19 Uhr zur Reeperbahn.', ride, 32, 52, 220, 80, 4],
  [7, 1, 'Fahrradpositionen', 'Geografische Koordinaten aller Fahrräder je Zeitschritt (Längengrad, Breitengrad).', { value: positions }, 670, 0, 220, 80, null, true],
  [12, 1, 'Räder an Grindelallee', 'Fahrräder an der Station Bogenstraße / Grindelallee (Ziel der Morgenpendler).', { value: atStation(6) }, 670, 120, 220, 80, null, true],
  [13, 1, 'Räder an Reeperbahn', 'Fahrräder an der Station S Reeperbahn / Königstraße (Ziel der Abendpendler).', { value: atStation(2) }, 670, 240, 220, 80, null, true]
]
// [number, from, to, type] - type 3 = agent→population, 0 = link
const edges = [
  [8, 4, 5, 3], [9, 3, 5, 0], [10, 3, 6, 0], [11, 5, 7, 0],
  [14, 5, 12, 0], [15, 3, 12, 0], [16, 5, 13, 0], [17, 3, 13, 0]
]

console.log(`
BEGIN;
INSERT INTO models (id, "internalName", "publicName", description, "currentMajorVersion", "currentMinorVersion", "currentDraftVersion")
VALUES ('${MODEL}', 'StadtRAD – Fahrradverteilung (ABM-Test)', 'StadtRAD – Fahrradverteilung (ABM-Test)', ${quote(description)}, 0, 1, 1)
ON CONFLICT (id) DO UPDATE SET description = EXCLUDED.description;
INSERT INTO models_versions (id, "modelId", "majorVersion", "minorVersion", "draftVersion", "isLatest",
  "timeUnits", "timeStart", "timeLength", "timeStep", algorithm, globals, notes)
VALUES ('${VERSION}', '${MODEL}', 0, 1, 1, true, ${quote(settings.timeUnits)}, ${settings.timeStart}, ${settings.timeLength},
        ${settings.timeStep}, ${quote(settings.algorithm)}, '', ${quote(notes)})
ON CONFLICT (id) DO UPDATE SET "timeUnits" = EXCLUDED."timeUnits", "timeStart" = EXCLUDED."timeStart",
  "timeLength" = EXCLUDED."timeLength", "timeStep" = EXCLUDED."timeStep", algorithm = EXCLUDED.algorithm, notes = EXCLUDED.notes;
UPDATE models SET "latestDraftVersionId" = '${VERSION}'
WHERE id = '${MODEL}' AND "latestDraftVersionId" IS NULL;
INSERT INTO models_users ("modelId", "userId", role)
SELECT '${MODEL}', id, 4 FROM users WHERE (SELECT count(*) FROM users) = 1
AND NOT EXISTS (SELECT 1 FROM models_users WHERE "modelId" = '${MODEL}');
`)
for (const [number, type, name, text, data, x, y, width, height, parent, isOutput] of nodes) {
  console.log(`INSERT INTO nodes (id, "modelsVersionsId", type, name, description, data, position, width, height, "parentId", "isOutputParameter")
VALUES ('${id(number)}', '${VERSION}', ${type}, ${quote(name)}, ${quote(text)}, ${json(data)}, ${json({ x, y })},
        ${width}, ${height}, ${parent ? quote(id(parent)) : 'NULL'}, ${Boolean(isOutput)})
ON CONFLICT (id) DO UPDATE SET type = EXCLUDED.type, name = EXCLUDED.name, description = EXCLUDED.description,
  data = EXCLUDED.data, "parentId" = EXCLUDED."parentId", "isOutputParameter" = EXCLUDED."isOutputParameter";`)
}
for (const [number, from, to, type] of edges) {
  console.log(`INSERT INTO edges (id, "modelsVersionsId", type, "sourceId", "targetId", "sourceHandle", "targetHandle")
VALUES ('${id(number)}', '${VERSION}', ${type}, '${id(from)}', '${id(to)}', 'source-right', 'target-left')
ON CONFLICT (id) DO NOTHING;`)
}
console.log('COMMIT;')
