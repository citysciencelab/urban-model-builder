import { useEffect, useMemo, useRef, useState } from "react";
import * as L from "leaflet";
import {
  OgcApiFeaturesClient,
  resolveFeatureSource,
  type OgcEndpoint,
} from "hcu-urban-model-builder-backend";
import { Icon } from "../utils/icon.tsx";

// One client per endpoint, so its schema and service kind caches are shared between nodes.
const clients = new Map<string, OgcApiFeaturesClient>();
function clientFor(baseUrl: string) {
  if (!clients.has(baseUrl))
    clients.set(baseUrl, new OgcApiFeaturesClient(baseUrl));
  return clients.get(baseUrl)!;
}

const PAGE_SIZE = 50;
// Features take the node type's colour with an ink outline (UMB Design System).
// Leaflet writes SVG attributes, where var() does not resolve, so the tokens are read.
function featureColors(element: Element) {
  const style = getComputedStyle(element);
  return {
    fill: style.getPropertyValue("--node-ogc-api-features").trim() || "#c1a7cd",
    stroke: style.getPropertyValue("--ink").trim() || "#000",
  };
}
// Property keys (lower-cased) that usually hold a human-readable feature name.
const LABEL_KEYS = [
  "name",
  "title",
  "label",
  "bezeichnung",
  "titel",
  "beschreibung",
  "description",
];

type Status = { text: string; error?: boolean } | null;
type Item = { feature: any; index: number; label: string; search: string };

function featureLabel(feature: any, index: number) {
  const properties = feature.properties ?? {};
  const key = Object.keys(properties).find(
    (k) =>
      LABEL_KEYS.includes(k.toLowerCase()) &&
      properties[k] != null &&
      properties[k] !== "",
  );
  if (key) return String(properties[key]);
  return feature.id != null ? String(feature.id) : `Feature ${index + 1}`;
}

function formatValue(value: unknown) {
  if (value == null || value === "") return null;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function countPositions(coordinates: unknown): number {
  if (!Array.isArray(coordinates)) return 0;
  if (typeof coordinates[0] === "number") return 1;
  return coordinates.reduce(
    (sum: number, part) => sum + countPositions(part),
    0,
  );
}

function describeGeometry(geometry: any) {
  if (!geometry) return null;
  if (geometry.type === "Point") {
    return `Point (${geometry.coordinates.map((c: number) => c.toFixed(5)).join(", ")})`;
  }
  if (geometry.type === "GeometryCollection") {
    return `GeometryCollection · ${geometry.geometries?.length ?? 0} parts`;
  }
  return `${geometry.type} · ${countPositions(geometry.coordinates)} vertices`;
}

type FeaturePreviewProps = {
  nodeData: any;
  // Endpoints configured on the model version, resolved like in the simulation.
  ogcEndpoints?: OgcEndpoint[] | null;
};

export function FeaturePreview({
  nodeData,
  ogcEndpoints,
}: FeaturePreviewProps) {
  const [mode, setMode] = useState<"map" | "list">("map");
  const [features, setFeatures] = useState<any[]>([]);
  const [status, setStatus] = useState<Status>(null);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<number | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Feature index to open and scroll to once the list has rendered it.
  const pendingScroll = useRef<number | null>(null);
  const { collectionId, query } = nodeData;
  const { endpoint, apiId } = resolveFeatureSource(nodeData, ogcEndpoints);
  const baseUrl = endpoint.baseUrl;
  const queryKey = JSON.stringify(query ?? {});

  useEffect(() => {
    let active = true;
    setFeatures([]);
    if (!collectionId) return;
    setStatus({ text: "Loading features…" });
    clientFor(baseUrl)
      .fetchFeatures(apiId, collectionId, {
        ...JSON.parse(queryKey),
        skipGeometry: false,
        properties: [],
      })
      .then((result) => {
        if (!active) return;
        setFeatures(result.features);
        setStatus(
          result.features.length ? null : { text: "No matching features" },
        );
      })
      .catch((error) => {
        if (active)
          setStatus({
            text: `Could not load features: ${error.message}`,
            error: true,
          });
      });
    return () => {
      active = false;
    };
  }, [baseUrl, apiId, collectionId, queryKey]);

  const items = useMemo<Item[]>(
    () =>
      features.map((feature, index) => {
        const label = featureLabel(feature, index);
        const values = Object.values(feature.properties ?? {})
          .map(formatValue)
          .filter(Boolean);
        return {
          feature,
          index,
          label,
          search: [label, ...values].join(" ").toLowerCase(),
        };
      }),
    [features],
  );

  const filteredItems = useMemo(() => {
    const term = filter.trim().toLowerCase();
    return term ? items.filter((item) => item.search.includes(term)) : items;
  }, [items, filter]);

  useEffect(() => {
    setLimit(PAGE_SIZE);
    setSelected(null);
  }, [items]);

  // Reassigned every render so the Leaflet click handlers see current state
  // without rebuilding the map.
  const selectFromMap = useRef((_index: number) => {});
  selectFromMap.current = (index: number) => {
    let position = filteredItems.findIndex((item) => item.index === index);
    if (position === -1) {
      setFilter("");
      position = index;
    }
    setLimit(
      Math.max(limit, Math.ceil((position + 1) / PAGE_SIZE) * PAGE_SIZE),
    );
    setSelected(index);
    setMode("list");
    pendingScroll.current = index;
  };

  useEffect(() => {
    const index = pendingScroll.current;
    if (index === null || mode !== "list" || !list.current) return;
    const element = list.current.querySelector<HTMLDetailsElement>(
      `[data-index="${index}"]`,
    );
    if (!element) return;
    pendingScroll.current = null;
    element.open = true;
    // Scroll only the list; scrollIntoView would also shift the canvas viewport.
    list.current.scrollTop = element.offsetTop;
  });

  useEffect(() => {
    if (mode !== "map" || !container.current || !items.length) return;
    // Wheel zoom stays enabled: the container carries `nowheel`, so React Flow
    // leaves wheel events over the map to Leaflet instead of zooming the canvas.
    const map = L.map(container.current).setView([53.55, 10], 10);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map);
    const itemsByFeature = new Map(items.map((item) => [item.feature, item]));
    const colors = featureColors(container.current);
    try {
      const layer = L.geoJSON(features as any, {
        style: {
          color: colors.stroke,
          fillColor: colors.fill,
          weight: 1.5,
          fillOpacity: 0.45,
        },
        pointToLayer: (_feature, latlng) =>
          L.circleMarker(latlng, {
            radius: 5,
            color: colors.stroke,
            fillColor: colors.fill,
            weight: 1,
            fillOpacity: 0.9,
          }),
        onEachFeature: (feature, featureLayer) => {
          const item = itemsByFeature.get(feature)!;
          featureLayer.bindTooltip(item.label, { sticky: true });
          featureLayer.on("click", () => selectFromMap.current(item.index));
        },
      }).addTo(map);
      if (layer.getBounds().isValid())
        map.fitBounds(layer.getBounds(), { padding: [16, 16], maxZoom: 16 });
    } catch {
      setStatus({
        text: "Geometry could not be displayed. Switch to List to inspect the results.",
        error: true,
      });
    }
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      map.remove();
    };
  }, [mode, items]);

  if (!collectionId) return null;
  const isFiltered = mode === "list" && filteredItems.length !== items.length;
  const remaining = filteredItems.length - limit;

  return (
    <section className="feature-preview nodrag nopan">
      <div className="feature-preview__toolbar">
        <div
          className="feature-preview__toggle"
          role="group"
          aria-label="Feature view"
        >
          <button
            type="button"
            className="feature-preview__toggle-btn"
            aria-pressed={mode === "map"}
            onClick={() => setMode("map")}
          >
            <Icon icon="map" /> Map
          </button>
          <button
            type="button"
            className="feature-preview__toggle-btn"
            aria-pressed={mode === "list"}
            onClick={() => setMode("list")}
          >
            <Icon icon="list" /> List
          </button>
        </div>
        <span className="feature-preview__count">
          {isFiltered && `${filteredItems.length} of `}
          {items.length} {items.length === 1 ? "feature" : "features"}
        </span>
      </div>

      {status && (
        <div
          role="status"
          className={`feature-preview__status${status.error ? " --error" : ""}`}
        >
          {status.text}
        </div>
      )}

      {items.length > 0 &&
        (mode === "map" ? (
          <>
            <div ref={container} className="feature-preview__map nowheel" />
            {!features.some((feature) => feature.geometry) && (
              <div className="feature-preview__status">
                These results have no geometry. Switch to List to inspect them.
              </div>
            )}
          </>
        ) : (
          <div className="feature-preview__panel">
            <div className="feature-preview__filter">
              <input
                type="search"
                placeholder={`Filter ${items.length} features…`}
                aria-label="Filter features"
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                  setLimit(PAGE_SIZE);
                }}
              />
            </div>
            <div ref={list} className="feature-preview__list nowheel">
              {filteredItems
                .slice(0, limit)
                .map(({ feature, index, label }) => (
                  <details
                    key={`${feature.id ?? index}-${index}`}
                    data-index={index}
                    className={`feature-preview__item${selected === index ? " --selected" : ""}`}
                  >
                    <summary>
                      <span className="feature-preview__index">
                        {index + 1}
                      </span>
                      <span className="feature-preview__label" title={label}>
                        {label}
                      </span>
                      <span className="feature-preview__meta">
                        {feature.geometry?.type ?? "No geometry"}
                      </span>
                    </summary>
                    <dl className="feature-preview__props">
                      {Object.entries(feature.properties ?? {}).map(
                        ([key, value]) => {
                          const text = formatValue(value);
                          return (
                            <div key={key}>
                              <dt title={key}>{key}</dt>
                              {text === null ? (
                                <dd className="--empty">—</dd>
                              ) : (
                                <dd title={text}>{text}</dd>
                              )}
                            </div>
                          );
                        },
                      )}
                      <div className="--geometry">
                        <dt>geometry</dt>
                        <dd>{describeGeometry(feature.geometry) ?? "—"}</dd>
                      </div>
                    </dl>
                  </details>
                ))}
              {filteredItems.length === 0 && (
                <div className="feature-preview__status">
                  No features match “{filter}”
                </div>
              )}
              {remaining > 0 && (
                <button
                  type="button"
                  className="feature-preview__more"
                  onClick={() => setLimit(limit + PAGE_SIZE)}
                >
                  Show {Math.min(PAGE_SIZE, remaining)} more ({remaining}{" "}
                  remaining)
                </button>
              )}
            </div>
          </div>
        ))}
    </section>
  );
}
