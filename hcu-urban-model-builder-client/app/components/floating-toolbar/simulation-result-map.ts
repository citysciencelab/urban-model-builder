import Component from '@glimmer/component';
import { action } from '@ember/object';
import { service } from '@ember/service';
import type IntlService from 'ember-intl/services/intl';
import * as L from 'leaflet';
import { DEFAULT_CHART_COLOR_PALETTE } from 'hcu-urban-model-builder-client/components/floating-toolbar/simulate-modal';
import {
  groupScatterPoints,
  isGeographic,
  type ScatterDataset,
  type ScatterView,
} from 'hcu-urban-model-builder-client/utils/scatter-points';

const OSM_ATTRIBUTION = '© OpenStreetMap contributors';

/** Lets the simulation modal export what the map shows. */
export type SimulationResultMapApi = {
  // The map as it is shown, as a PNG data URL; `caption` is printed on top.
  toPng: (caption: string) => string;
};

export interface FloatingToolbarSimulationResultMapSignature {
  Args: {
    // One time step of a scatter result, tracked agents taken out (see
    // buildScatterView); x is drawn as longitude, y as latitude.
    view: ScatterView | null;
    // Changes when a new result is shown, so the map re-fits its view.
    fitKey: unknown;
    onRegister?: (api: SimulationResultMapApi) => void;
    onUnregister?: (api: SimulationResultMapApi) => void;
  };
  Element: HTMLDivElement;
}

// Everything the map draws, in drawing order, so the Leaflet layers and the
// PNG export show the same.
type MarkerShape = {
  kind: 'marker';
  latLng: L.LatLng;
  radius: number;
  color: string;
  weight: number;
  opacity: number;
  fillColor: string;
  fillOpacity: number;
  tooltip: string;
  // Shown permanently above the marker (tracked agents).
  label?: string;
};
type TrailShape = {
  kind: 'trail';
  latLngs: L.LatLng[];
  color: string;
  weight: number;
  opacity: number;
};
type Shape = MarkerShape | TrailShape;

export default class FloatingToolbarSimulationResultMapComponent extends Component<FloatingToolbarSimulationResultMapSignature> {
  @service declare intl: IntlService;
  private map?: L.Map;
  private points?: L.LayerGroup;
  private resizeObserver?: ResizeObserver;
  private fittedKey: unknown;
  private api: SimulationResultMapApi = {
    toPng: (caption) => this.toPng(caption),
  };

  get series() {
    return this.args.view?.series ?? [];
  }

  get agents() {
    return this.args.view?.agents ?? [];
  }

  // Same order as echarts assigns its palette, so map and chart colors match.
  get legend() {
    return [
      ...this.series.map((series, index) => ({
        name: series.name,
        color: this.colorOf(series, index),
      })),
      ...this.agents.map((agent) => ({
        name: agent.label,
        color: agent.color,
      })),
    ];
  }

  get skippedCount() {
    return this.series
      .flatMap((series) => series.data)
      .filter((point) => point.value && !isGeographic(point.value)).length;
  }

  get hasPoints() {
    return (
      this.agents.some((agent) => agent.position) ||
      this.series.some((series) => series.data.some((point) => point.value))
    );
  }

  // Points sharing a position become one marker whose area grows with their
  // count; tracked agents follow above them: trail, then labelled marker.
  private get shapes(): Shape[] {
    const faded = this.args.view?.faded ?? false;
    const shapes: Shape[] = [];

    this.series.forEach((series, index) => {
      const color = this.colorOf(series, index);
      for (const { ids, value } of groupScatterPoints(series.data)) {
        if (!isGeographic(value)) continue;
        const count = ids.length;
        shapes.push({
          kind: 'marker',
          latLng: L.latLng(value[1], value[0]),
          radius: Math.min(20, 5 * Math.sqrt(count)),
          color,
          weight: 1,
          opacity: faded ? 0.35 : 1,
          fillColor: color,
          fillOpacity: faded ? 0.2 : 0.7,
          tooltip:
            count > 1
              ? `${series.name}: ${this.intl.t(
                  'components.simulate_modal.points_count',
                  { count },
                )}`
              : `${series.name} ${ids[0]}`,
        });
      }
    });

    for (const agent of this.agents) {
      const trail = agent.trail
        .filter(isGeographic)
        .map(([x, y]) => L.latLng(y, x));
      if (trail.length > 1) {
        shapes.push({
          kind: 'trail',
          latLngs: trail,
          color: agent.color,
          weight: 3,
          opacity: 0.8,
        });
      }
    }
    for (const agent of this.agents) {
      if (!agent.position || !isGeographic(agent.position)) continue;
      shapes.push({
        kind: 'marker',
        latLng: L.latLng(agent.position[1], agent.position[0]),
        radius: 8,
        color: '#000',
        weight: 2,
        opacity: 1,
        fillColor: agent.color,
        fillOpacity: 1,
        tooltip: agent.label,
        label: agent.label,
      });
    }
    return shapes;
  }

  @action
  setup(element: HTMLElement) {
    this.map = L.map(element).setView([53.55, 10], 10);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
      // Loaded with CORS, so the PNG export may draw the tiles.
      crossOrigin: 'anonymous',
    }).addTo(this.map);
    this.points = L.layerGroup().addTo(this.map);
    // The modal may still be animating or resizing when the map is created.
    this.resizeObserver = new ResizeObserver(() => {
      this.map?.invalidateSize();
      // A view fitted while the map had no size yet is fitted once it has one.
      if (this.fittedKey !== this.args.fitKey) this.draw();
    });
    this.resizeObserver.observe(element);
    this.draw();
    this.args.onRegister?.(this.api);
  }

  @action
  draw() {
    if (!this.map || !this.points) return;
    this.points.clearLayers();
    const bounds = L.latLngBounds([]);

    for (const shape of this.shapes) {
      if (shape.kind === 'trail') {
        L.polyline(shape.latLngs, {
          color: shape.color,
          weight: shape.weight,
          opacity: shape.opacity,
          interactive: false,
        }).addTo(this.points);
        continue;
      }
      const marker = L.circleMarker(shape.latLng, {
        radius: shape.radius,
        color: shape.color,
        weight: shape.weight,
        opacity: shape.opacity,
        fillColor: shape.fillColor,
        fillOpacity: shape.fillOpacity,
      });
      marker.bindTooltip(
        this.textElement(shape.tooltip),
        shape.label
          ? {
              permanent: true,
              direction: 'top',
              offset: [0, -8],
              className: 'simulation-result-map__agent-label',
            }
          : {},
      );
      marker.addTo(this.points);
      bounds.extend(shape.latLng);
    }

    // Fit once per result; later time steps keep the user's pan and zoom.
    // Without a size, Leaflet computes a broken zoom, so fitting waits.
    const size = this.map.getSize();
    if (
      this.fittedKey !== this.args.fitKey &&
      bounds.isValid() &&
      size.x > 0 &&
      size.y > 0
    ) {
      this.map.fitBounds(bounds, { padding: [24, 24], maxZoom: 16 });
      this.fittedKey = this.args.fitKey;
    }
  }

  @action
  teardown() {
    this.args.onUnregister?.(this.api);
    this.resizeObserver?.disconnect();
    this.map?.remove();
    this.map = undefined;
  }

  /**
   * Draws the map as shown onto a canvas: the loaded tiles, every shape, a
   * caption, the legend and the OpenStreetMap attribution. Should the tiles
   * not be exportable (no CORS), the image is drawn without them.
   */
  private toPng(caption: string) {
    try {
      return this.renderPng(caption, true);
    } catch (error) {
      if ((error as Error)?.name !== 'SecurityError') throw error;
      return this.renderPng(caption, false);
    }
  }

  private renderPng(caption: string, withTiles: boolean) {
    const map = this.map;
    if (!map) throw new Error('The map is not shown.');
    const { x: width, y: height } = map.getSize();
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext('2d')!;
    context.scale(scale, scale);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);

    if (withTiles) {
      const container = map.getContainer();
      const origin = container.getBoundingClientRect();
      // Screen rectangles include Leaflet's pan and zoom transforms.
      const factor = width / (origin.width || width);
      for (const tile of container.querySelectorAll<HTMLImageElement>(
        'img.leaflet-tile',
      )) {
        if (!tile.complete || !tile.naturalWidth) continue;
        const rect = tile.getBoundingClientRect();
        context.drawImage(
          tile,
          (rect.left - origin.left) * factor,
          (rect.top - origin.top) * factor,
          rect.width * factor,
          rect.height * factor,
        );
      }
    }

    const labels: MarkerShape[] = [];
    for (const shape of this.shapes) {
      if (shape.kind === 'trail') {
        context.beginPath();
        shape.latLngs.forEach((latLng, index) => {
          const point = map.latLngToContainerPoint(latLng);
          if (index === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        });
        context.globalAlpha = shape.opacity;
        context.strokeStyle = shape.color;
        context.lineWidth = shape.weight;
        context.lineJoin = 'round';
        context.lineCap = 'round';
        context.stroke();
        context.globalAlpha = 1;
        continue;
      }
      const point = map.latLngToContainerPoint(shape.latLng);
      context.beginPath();
      context.arc(point.x, point.y, shape.radius, 0, Math.PI * 2);
      context.globalAlpha = shape.fillOpacity;
      context.fillStyle = shape.fillColor;
      context.fill();
      context.globalAlpha = shape.opacity;
      context.strokeStyle = shape.color;
      context.lineWidth = shape.weight;
      context.stroke();
      context.globalAlpha = 1;
      if (shape.label) labels.push(shape);
    }

    // Labels last, so no marker covers them.
    context.font = 'bold 12px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'bottom';
    for (const shape of labels) {
      const point = map.latLngToContainerPoint(shape.latLng);
      const y = point.y - shape.radius - 4;
      context.lineWidth = 3;
      context.strokeStyle = '#ffffff';
      context.strokeText(shape.label!, point.x, y);
      context.fillStyle = '#000000';
      context.fillText(shape.label!, point.x, y);
    }

    this.drawBox(context, 8, 8, [caption], 'bold 12px sans-serif');
    this.drawLegend(context, height);
    context.font = '10px sans-serif';
    const attributionWidth = context.measureText(OSM_ATTRIBUTION).width + 8;
    context.fillStyle = 'rgba(255, 255, 255, 0.8)';
    context.fillRect(
      width - attributionWidth,
      height - 16,
      attributionWidth,
      16,
    );
    context.fillStyle = '#333333';
    context.textAlign = 'right';
    context.textBaseline = 'middle';
    context.fillText(OSM_ATTRIBUTION, width - 4, height - 8);

    return canvas.toDataURL('image/png');
  }

  private drawBox(
    context: CanvasRenderingContext2D,
    x: number,
    y: number,
    lines: string[],
    font: string,
  ) {
    context.font = font;
    const lineHeight = 16;
    const boxWidth =
      Math.max(...lines.map((line) => context.measureText(line).width)) + 16;
    context.fillStyle = 'rgba(255, 255, 255, 0.9)';
    context.fillRect(x, y, boxWidth, lines.length * lineHeight + 8);
    context.fillStyle = '#000000';
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    lines.forEach((line, index) =>
      context.fillText(line, x + 8, y + 4 + lineHeight * (index + 0.5)),
    );
  }

  private drawLegend(context: CanvasRenderingContext2D, height: number) {
    const items = this.legend;
    if (!items.length) return;
    const lineHeight = 18;
    context.font = '12px sans-serif';
    const boxWidth =
      Math.max(...items.map((item) => context.measureText(item.name).width)) +
      36;
    const boxHeight = items.length * lineHeight + 8;
    const top = height - boxHeight - 24;
    context.fillStyle = 'rgba(255, 255, 255, 0.9)';
    context.fillRect(8, top, boxWidth, boxHeight);
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    items.forEach((item, index) => {
      const y = top + 4 + lineHeight * (index + 0.5);
      context.beginPath();
      context.arc(22, y, 5, 0, Math.PI * 2);
      context.fillStyle = item.color;
      context.fill();
      context.strokeStyle = '#000000';
      context.lineWidth = 1;
      context.stroke();
      context.fillStyle = '#000000';
      context.fillText(item.name, 34, y);
    });
  }

  // Leaflet renders tooltip strings as HTML, so names go in as plain text.
  private textElement(text: string) {
    const element = document.createElement('span');
    element.textContent = text;
    return element;
  }

  private colorOf(series: ScatterDataset, index: number) {
    return (
      series.itemStyle?.color ??
      DEFAULT_CHART_COLOR_PALETTE[index % DEFAULT_CHART_COLOR_PALETTE.length]!
    );
  }
}
