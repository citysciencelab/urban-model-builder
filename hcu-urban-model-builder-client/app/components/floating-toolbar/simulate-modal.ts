import { action } from '@ember/object';
import { scheduleOnce } from '@ember/runloop';
import { service } from '@ember/service';
import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import type FeathersService from 'hcu-urban-model-builder-client/services/feathers';
import type Store from '@ember-data/store';
import type Node from 'hcu-urban-model-builder-client/models/node';
import {
  EdgeType,
  NodeType,
  Roles,
  SimulationAdapter,
} from 'hcu-urban-model-builder-backend';
import * as echarts from 'echarts';
import type ModelsVersion from 'hcu-urban-model-builder-client/models/models-version';
import type EventBus from 'hcu-urban-model-builder-client/services/event-bus';
import type Scenario from 'hcu-urban-model-builder-client/models/scenario';
import type ScenariosValue from 'hcu-urban-model-builder-client/models/scenarios-value';
import type EmberReactConnectorService from 'hcu-urban-model-builder-client/services/ember-react-connector';
import type StoreEventEmitterService from 'hcu-urban-model-builder-client/services/store-event-emitter';
import { task, timeout } from 'ember-concurrency';
import config from 'hcu-urban-model-builder-client/config/environment';
import type FloatingToolbarDropdownManagerService from 'hcu-urban-model-builder-client/services/floating-toolbar-dropdown-manager';
import type ModelDialogsService from 'hcu-urban-model-builder-client/services/model-dialogs';
import { cached } from '@glimmer/tracking';
import { TrackedAsyncData } from 'ember-async-data';
import { downloadUtf8Json } from 'hcu-urban-model-builder-client/utils/utf8-json';
import type IntlService from 'ember-intl/services/intl';
import type ScenarioSelectionService from 'hcu-urban-model-builder-client/services/scenario-selection';
import type { ActivePreset } from 'hcu-urban-model-builder-client/services/scenario-selection';
import type {
  ChartEditorResult,
  ChartEditorSource,
} from 'hcu-urban-model-builder-client/components/chart-editor-sidebar';
import {
  agentGroup,
  agentKey,
  buildScatterView,
  groupScatterPoints,
  toPointData,
  withAgentIdentity,
  type AgentGroup,
  type ScatterDataset,
  type ScatterPoint,
} from 'hcu-urban-model-builder-client/utils/scatter-points';
import { agentNamesOf } from 'hcu-urban-model-builder-client/utils/agent-names';
import {
  hasGeographicPoints,
  scatterGeoJson,
} from 'hcu-urban-model-builder-client/utils/scatter-geojson';
import { formatTimeStep } from 'hcu-urban-model-builder-client/utils/time-step';
import type { SimulationResultMapApi } from 'hcu-urban-model-builder-client/components/floating-toolbar/simulation-result-map';
import type { OutputGroup } from 'hcu-urban-model-builder-client/components/output-group-picker';
import {
  buildChartEditorOption,
  buildPieOption,
  pieLinesFromOption,
  pieSlicesAt,
  pieStepCount,
  type ChartEntry,
  type PieLine,
} from 'hcu-urban-model-builder-client/utils/chart-editor-option';

export interface FloatingToolbarSimulateModalSignature {
  // The arguments accepted by the component
  Args: {
    model: ModelsVersion;
  };
  // Any blocks yielded by the component
  Blocks: {
    default: [];
  };
  // The element to which `...attributes` is applied in the component template
  Element: null;
}

enum TabName {
  TimeSeries = 'time-series',
  ScatterPlot = 'scatter-plot',
}

enum ChartMode {
  Line = 'line',
  Bar = 'bar',
}

enum ScatterView {
  Chart = 'chart',
  Map = 'map',
}

type SimulationResult = Awaited<
  ReturnType<SimulationAdapter<any>['getResults']>
>;

type TimeSeriesDataset = Awaited<
  ReturnType<FloatingToolbarSimulateModalComponent['getTimeSeriesDataset']>
>;
type ScatterPlotDataset = Awaited<
  ReturnType<FloatingToolbarSimulateModalComponent['getScatterPlotDataset']>
>;

// Point helpers moved to utils/scatter-points; re-exported for existing imports.
export {
  groupScatterPoints,
  toPointData,
  type GroupedScatterPoint,
  type ScatterPoint,
} from 'hcu-urban-model-builder-client/utils/scatter-points';

type ChartSeries = {
  type: 'line';
  name: string;
  data: number[];
  color?: string;
};

type SimulationBatchWorkerMessage =
  | {
      type: 'progress';
      completed: number;
      total: number;
      elapsedMs: number;
      estimatedRemainingMs: number;
    }
  | { type: 'complete'; results: SimulationResult[] }
  | {
      type: 'error';
      error: { name: string; message: string; data?: unknown; stack?: string };
    };

const BASE_SPEED = 20;

// Each run is simulated sequentially in the worker and, once saved, ends up
// stored as a full result blob - an unbounded deviation count would let one
// click keep the worker busy for a very long time and produce a saved payload
// beyond the backend's Socket.IO message limit. The ceiling comes from
// config/environment.js.
const MAX_DEVIATION_COUNT = config.APP.MAX_SIMULATION_BATCH_RUNS;

export function clampDeviationCount(value: unknown): number {
  const count = Math.floor(Number(value));
  return Number.isFinite(count)
    ? Math.min(MAX_DEVIATION_COUNT, Math.max(1, count))
    : 1;
}

// Echarts' own default theme palette (model/globalDefault.js) - series
// without an explicit color are auto-assigned from this list in order, so we
// replicate it to fill in real colors for the stored-results color picker
// instead of guessing/hardcoding a single fallback color.
export const DEFAULT_CHART_COLOR_PALETTE = [
  '#5470c6',
  '#91cc75',
  '#fac858',
  '#ee6666',
  '#73c0de',
  '#3ba272',
  '#fc8452',
  '#9a60b4',
  '#ea7ccc',
];

// Chart editor entry standing in for an unsaved live simulation run.
const LIVE_CHART_EDITOR_RESULT_ID = '__live__';

// The most results the backend returns per request.
const CHART_EDITOR_RESULTS_PAGE_SIZE = 100;

// A stored result as the chart editor lists it before its data is loaded.
type ChartEditorResultSummary = { id: string; name: string; runCount: number };

type EmberBasicDropdownAPI = { actions: { close: () => void } };

type StoredSimulationResult = {
  id: string;
  name: string;
  result: SimulationResult & {
    batchResults?: SimulationResult[];
    batchScenarios?: Record<string, number>[];
  };
  scenario: Record<string, number>;
  scenariosId?: string | null;
  scenarioName?: string | null;
  createdAt: string;
  displayCreatedAt: string;
};

type StoredParameterInput = {
  nodeId: string;
  name: string;
  value: number | string;
  min?: number;
  max?: number;
  step?: number;
};

type StoredChartCard = {
  id: string;
  title: string;
  dataset: TimeSeriesDataset;
};

// A chart saved from the chart editor (see simulationChartConfigSchema in the
// backend). Entries with `resultId` null draw whichever result the chart is
// shown for; the others a fixed stored result, for comparison.
type SavedChartConfig = {
  chartMode: 'line' | 'bar';
  tightYAxis?: boolean;
  pie?: { timeIndex: number };
  entries: {
    resultId: string | null;
    resultName?: string;
    sourceIds: string[];
    variables: { name: string; color?: string }[];
  }[];
};

type SavedChart = {
  id: string;
  name: string;
  config: SavedChartConfig;
};

// A pie chart of every drawn line at one time step.
type PieState = { timeIndex: number; times: number[]; lines: PieLine[] };

// Clicks on the zoomed chart right after a pointerdown closed the pie
// popover only close it; they don't open the next one.
const PIE_CLOSE_CLICK_GRACE_MS = 600;

const byName = <T extends { name: string }>(items: T[]) =>
  [...items].sort((a, b) => a.name.localeCompare(b.name));

// The models service methods for output groups, saved charts and the stored
// results they compare.
type ChartSettingsService = {
  findSimulationOutputGroups(query: {
    modelsVersionsId: string;
  }): Promise<OutputGroup[]>;
  saveSimulationOutputGroup(data: {
    modelsVersionsId: string;
    id?: string;
    name: string;
    variables: string[];
  }): Promise<OutputGroup>;
  deleteSimulationOutputGroup(data: { id: string }): Promise<unknown>;
  findSimulationCharts(query: {
    modelsVersionsId: string;
  }): Promise<SavedChart[]>;
  saveSimulationChart(data: {
    modelsVersionsId: string;
    id?: string;
    name: string;
    config: SavedChartConfig;
  }): Promise<SavedChart>;
  deleteSimulationChart(data: { id: string }): Promise<unknown>;
  findSimulationResults(query: {
    modelsVersionsId: string;
    id: string;
    $limit: number;
  }): Promise<{ data: StoredSimulationResult[] }>;
};

// The part of echarts' internal model that knows the colors it drew with.
type EchartsInternals = {
  getModel(): {
    getSeriesByIndex(index: number):
      | {
          getData(): {
            getVisual(key: 'style'): { fill?: unknown; stroke?: unknown };
          };
        }
      | undefined;
  };
};

const isSameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

export default class FloatingToolbarSimulateModalComponent extends Component<FloatingToolbarSimulateModalSignature> {
  readonly DEBOUNCE_MS = 250;

  @service declare feathers: FeathersService;
  @service declare store: Store;
  @service declare storeEventEmitter: StoreEventEmitterService;
  @service declare eventBus: EventBus;
  @service declare emberReactConnector: EmberReactConnectorService;
  @service
  declare floatingToolbarDropdownManager: FloatingToolbarDropdownManagerService;
  @service declare modelDialogs: ModelDialogsService;
  @service declare intl: IntlService;
  @service declare scenarioSelection: ScenarioSelectionService;
  basicDropdownInstance: EmberBasicDropdownAPI | null = null;

  @tracked show = false;

  @tracked isClientSideCalculation = true;
  @tracked activeTab: TabName = TabName.TimeSeries;
  @tracked tabNames = Object.values(TabName);
  @tracked chartMode: ChartMode = ChartMode.Line;
  // The scatter tab draws its points either as an echarts chart or on a map.
  @tracked scatterView: ScatterView = ScatterView.Chart;
  // Time step the live scatter chart/map currently shows.
  @tracked scatterStepIndex = 0;
  // Time step the stored scatter chart/map shows; starts at the last step.
  @tracked storedScatterStepIndex = 0;
  // Agents highlighted in the scatter chart/map (keys from agentKey), in the
  // order they were picked, which also assigns their colours. Kept across
  // runs and results so an agent stays tracked while comparing them.
  @tracked trackedAgents: string[] = [];
  @tracked showOnlyTrackedAgents = false;
  @tracked showAgentTrails = true;
  @tracked showScatterPlotTab = false;
  @tracked showStoredScatterPlotTab = false;

  @tracked isPlaying = false;
  @tracked animationCursor = 0.01;
  @tracked speed = 1;
  @tracked time = -1;

  @tracked chartContainer?: HTMLElement;
  @tracked chart?: echarts.ECharts;

  @tracked simulationResult?: SimulationResult | null;
  // The parameter values and the preset the current result was simulated
  // with, taken when its run started. Saving uses these, not the values at
  // save time, which may have changed during a long run.
  private simulatedScenario?: {
    values: Record<string, number>;
    preset: ActivePreset | null;
  };

  @tracked simulationError?: any;
  @tracked simulationErrorNode: Node | null = null;

  @tracked currentDataset: TimeSeriesDataset | ScatterPlotDataset | null = null;
  @tracked isSavingResult = false;
  @tracked isCurrentResultSaved = false;
  @tracked simulationName = 'Simulation 1';
  @tracked deviationCount = 1;
  @tracked isBatchRunning = false;
  @tracked completedSimulations = 0;
  @tracked totalSimulations = 0;
  @tracked estimatedRemainingMs = 0;
  @tracked batchResults: SimulationResult[] = [];
  @tracked batchScenarios: Record<string, number>[] = [];
  @tracked batchTimeSeriesDatasets: TimeSeriesDataset[] = [];
  @tracked selectedBatchRun = -1;
  private simulationNameWasEdited = false;
  private simulationWorker?: Worker;
  private simulationWorkerReject?: (reason: unknown) => void;

  // The stored-results modal renders its own chart independently of the live
  // simulation chart above (both can be open at the same time), so it gets its
  // own container/chart/dataset instead of reusing chartContainer/chart/currentDataset.
  @tracked resultsOpen = false;
  @tracked storedResults: StoredSimulationResult[] = [];
  @tracked resultsCount = 0;
  @tracked pendingStoredResultsLoads = 0;
  @tracked showInitialResultsProgress = false;
  @tracked initialResultsLoaded = 0;
  @tracked initialResultsTotal: number | null = null;
  private initialResultsLoadStarted = false;
  private initialResultsProgressTimer?: ReturnType<typeof setTimeout>;
  @tracked resultsPage = 1;
  @tracked isResultsListCollapsed = false;
  @tracked selectedStoredResult: StoredSimulationResult | null = null;
  @tracked storedChartContainer?: HTMLElement;
  // Counts stored scatter renders; see renderStoredResult.
  private storedRenderId = 0;
  @tracked storedChart?: echarts.ECharts;
  @tracked storedCurrentDataset: TimeSeriesDataset | ScatterPlotDataset | null =
    null;
  @tracked storedChartCards: StoredChartCard[] = [];
  @tracked storedChartSearch = '';

  get filteredStoredChartCards() {
    const query = this.storedChartSearch.trim().toLocaleLowerCase();
    const cards = this.storedChartCards.map((card) =>
      card.id === 'all'
        ? {
            ...card,
            title: `${card.title} (Simulation ${this.activeStoredRun + 1})`,
          }
        : card,
    );
    return query
      ? cards.filter(
          (card) =>
            card.id !== 'all' && card.title.toLocaleLowerCase().includes(query),
        )
      : cards;
  }
  @tracked storedBatchDatasets: TimeSeriesDataset[] = [];
  @tracked selectedStoredBatchRuns: number[] = [0];
  @tracked activeStoredRun = 0;

  get activeStoredRunChanges() {
    const result = this.selectedStoredResult;
    if (!result || this.activeStoredRun === 0) return [];
    const baseline = result.result.batchScenarios?.[0] ?? result.scenario;
    const scenario = result.result.batchScenarios?.[this.activeStoredRun];
    if (!scenario) return [];
    return [...new Set([...Object.keys(baseline), ...Object.keys(scenario)])]
      .filter((id) => baseline[id] !== scenario[id])
      .map((id) => ({
        id,
        name:
          this.storedParameterInputs.find((input) => input.nodeId === id)
            ?.name ?? id,
        before: baseline[id] ?? '—',
        after: scenario[id] ?? '—',
      }));
  }
  @tracked showStoredMedian = true;
  @tracked showStoredTunnel = true;
  @tracked showStoredExtendedFunctions = false;
  @tracked storedExtendedTab: 'inputs' | 'outputs' = 'inputs';
  @tracked enabledOverviewOutputs: string[] = [];
  private overviewOutputsInitialized = false;
  @tracked overviewOutputColors: Record<string, string> = {};
  @tracked overviewOutputSort: 'alphabetical' | 'value' = 'alphabetical';

  get overviewOutputOptions() {
    const options = (
      this.storedBatchDatasets[this.activeStoredRun]?.series ?? []
    ).map((series, index) => ({
      name: series.name,
      value: series.data[series.data.length - 1] ?? 0,
      enabled: this.enabledOverviewOutputs.includes(series.name),
      color:
        this.overviewOutputColors[series.name] ??
        series.color ??
        DEFAULT_CHART_COLOR_PALETTE[
          index % DEFAULT_CHART_COLOR_PALETTE.length
        ]!,
    }));
    return this.overviewOutputSort === 'value'
      ? options.sort((a, b) => b.value - a.value)
      : options.sort((a, b) => a.name.localeCompare(b.name));
  }

  @action selectStoredExtendedTab(tab: 'inputs' | 'outputs') {
    this.storedExtendedTab = tab;
  }

  @action setOverviewOutputSort(sort: 'alphabetical' | 'value') {
    this.overviewOutputSort = sort;
  }

  @action toggleOverviewOutput(name: string) {
    this.enabledOverviewOutputs = this.enabledOverviewOutputs.includes(name)
      ? this.enabledOverviewOutputs.filter((candidate) => candidate !== name)
      : [...this.enabledOverviewOutputs, name];
    this.renderStoredChartCards();
  }

  // Shared by the output chip's right-click and its invert button.
  @action toggleOtherOverviewOutputs(name: string, event: Event) {
    event.preventDefault();
    this.enabledOverviewOutputs = this.enabledOverviewOutputs.includes(name)
      ? [name]
      : this.overviewOutputOptions
          .filter((output) => output.name !== name)
          .map((output) => output.name);
    this.renderStoredChartCards();
  }

  @action setOverviewOutputColor(name: string, event: Event) {
    this.overviewOutputColors = {
      ...this.overviewOutputColors,
      [name]: (event.target as HTMLInputElement).value,
    };
    this.renderStoredChartCards();
  }
  @tracked storedParameterInputs: StoredParameterInput[] = [];
  @tracked storedMedianColor = '#5470c6';
  @tracked storedTunnelColor = '#5470c6';
  @tracked storedRunColors: Record<number, string> = {};
  @tracked useStoredTightYAxis = false;
  @tracked isGeneratingStoredChart = false;
  private storedCharts = new Map<string, echarts.ECharts>();
  // Per-series color overrides for the currently viewed stored result. Purely
  // client-side/session-only (never sent to the backend) - just a temporary
  // visualization tweak, reset whenever a different stored result is opened.
  @tracked storedSeriesColorOverrides: Record<string, string> = {};
  readonly resultsPageSize = 5;

  // A zoomed-in, near-fullscreen view of whichever chart (live or stored) was
  // clicked, rendered into its own chart instance so it can use the much
  // larger container size (and a higher devicePixelRatio) without touching
  // the small inline chart it was opened from.
  @tracked isChartZoomOpen = false;
  @tracked zoomedChartContext: 'live' | 'stored' | null = null;
  @tracked zoomedChartContainer?: HTMLElement;
  @tracked zoomedChart?: echarts.ECharts;
  @tracked zoomedStoredCardId: string | null = null;
  @tracked isChartEditorSidebarOpen = false;
  @tracked chartEditorResults: ChartEditorResult[] = [];
  @tracked chartEditorHasChanges = false;
  @tracked isChartEditorLoading = false;
  // Every run per result (a single entry for results without a batch), so
  // median, spread and individual runs can all be derived on demand.
  private chartEditorRuns = new Map<string, TimeSeriesDataset[]>();
  // Line color per result + variable, fixed when the variable is added.
  private chartEditorColors = new Map<string, string>();
  // Bumped on every zoom open/close so a slow results load that finishes
  // after the user moved on doesn't overwrite the newer editor state.
  private chartEditorLoadToken = 0;
  // The results list is only loaded once the sidebar is first opened.
  private isChartEditorPrepared = false;
  // Watches the zoom chart's own box rather than the window, so the chart
  // also follows the sidebar opening/closing (including its transition).
  private zoomedChartResizeObserver?: ResizeObserver;

  // Output groups and saved charts of this model version, loaded once the
  // results or the chart editor are first opened.
  @tracked outputGroups: OutputGroup[] = [];
  @tracked savedCharts: SavedChart[] = [];
  private chartSettingsLoad?: Promise<void>;
  // The results dialog shows either each output's own charts or the saved ones.
  @tracked storedChartView: 'standard' | 'saved' = 'standard';
  private savedCardCharts = new Map<string, echarts.ECharts>();
  // Name and runs of stored results that saved charts compare against.
  private resultRunsCache = new Map<
    string,
    Promise<{ name: string; runs: TimeSeriesDataset[] } | null>
  >();
  // The saved chart the zoom shows, if it was opened from one.
  @tracked zoomedSavedChartId: string | null = null;
  @tracked chartEditorChartName = '';
  @tracked isSavingChart = false;
  @tracked chartSaveMessage: string | null = null;
  // Chart type and y-axis range from before a saved chart applied its own.
  private displayBeforeSavedChart?: {
    chartMode: ChartMode;
    tightYAxis: boolean;
  };
  // The pie chart the zoom shows instead of the time series, if any.
  @tracked zoomedPie: PieState | null = null;
  // The small pie chart next to where the zoomed chart was clicked.
  @tracked piePopover: (PieState & { x: number; y: number }) | null = null;
  private suppressZoomClickUntil = 0;

  private get chartSettingsService() {
    return this.feathers.app.service(
      'models',
    ) as unknown as ChartSettingsService;
  }

  get canSaveChartSettings() {
    return (this.args.model.role ?? -1) >= Roles.collaborator;
  }

  get savedChartCards() {
    const query = this.storedChartSearch.trim().toLocaleLowerCase();
    return query
      ? this.savedCharts.filter((chart) =>
          chart.name.toLocaleLowerCase().includes(query),
        )
      : this.savedCharts;
  }

  // Output names of the overview chart, for applying a group to it.
  get overviewOutputNames() {
    return (this.storedBatchDatasets[this.activeStoredRun]?.series ?? []).map(
      (series) => series.name,
    );
  }

  @action selectStoredChartView(view: 'standard' | 'saved') {
    this.storedChartView = view;
    if (view === 'saved') void this.loadChartSettings();
  }

  private loadChartSettings() {
    this.chartSettingsLoad ??= (async () => {
      try {
        const service = this.chartSettingsService;
        const query = { modelsVersionsId: this.args.model.id! };
        const [groups, charts] = await Promise.all([
          service.findSimulationOutputGroups(query),
          service.findSimulationCharts(query),
        ]);
        if (this.isDestroying || this.isDestroyed) return;
        this.outputGroups = byName(groups.map(this.toOutputGroup));
        this.savedCharts = byName(charts.map(this.toSavedChart));
      } catch (error) {
        console.error('Failed to load output groups and saved charts', error);
        // Try again the next time they are needed.
        this.chartSettingsLoad = undefined;
      }
    })();
    return this.chartSettingsLoad;
  }

  private toOutputGroup = (group: OutputGroup): OutputGroup => ({
    id: group.id,
    name: group.name,
    variables: group.variables,
  });

  private toSavedChart = (chart: SavedChart): SavedChart => ({
    id: chart.id,
    name: chart.name,
    config: chart.config,
  });

  // Saving under an existing group's name replaces that group.
  @action async saveOutputGroup(name: string, variables: string[]) {
    const existing = this.outputGroups.find((group) =>
      isSameName(group.name, name),
    );
    if (
      existing &&
      !confirm(
        this.intl.t(
          'components.simulate_modal.confirm_overwrite_output_group',
          {
            name: existing.name,
          },
        ),
      )
    ) {
      return false;
    }
    try {
      const saved = await this.chartSettingsService.saveSimulationOutputGroup({
        modelsVersionsId: this.args.model.id!,
        ...(existing ? { id: existing.id } : {}),
        name,
        variables,
      });
      this.outputGroups = byName([
        ...this.outputGroups.filter((group) => group.id !== saved.id),
        this.toOutputGroup(saved),
      ]);
      return true;
    } catch (error) {
      console.error('Failed to save the output group', error);
      alert(this.intl.t('components.simulate_modal.output_group_save_failed'));
      return false;
    }
  }

  @action async deleteOutputGroup(group: OutputGroup) {
    if (
      !confirm(
        this.intl.t('components.simulate_modal.confirm_delete_output_group', {
          name: group.name,
        }),
      )
    ) {
      return;
    }
    await this.chartSettingsService.deleteSimulationOutputGroup({
      id: group.id,
    });
    this.outputGroups = this.outputGroups.filter(
      (candidate) => candidate.id !== group.id,
    );
  }

  // Selects exactly the group's variables the result offers.
  @action applyChartEditorGroup(resultId: string, group: OutputGroup) {
    const result = this.chartEditorResults.find(
      (candidate) => candidate.id === resultId,
    );
    if (!result) return;
    const names = new Set(group.variables);
    // Free the colors of removed variables first, so added ones can use them.
    for (const variable of result.variables) {
      if (variable.selected && !names.has(variable.name)) {
        this.chartEditorColors.delete(
          this.chartEditorColorKey(resultId, variable.name),
        );
      }
    }
    const firstRun = this.chartEditorRuns.get(resultId)?.[0];
    for (const variable of result.variables) {
      if (!variable.selected && names.has(variable.name)) {
        this.assignChartEditorColor(
          resultId,
          variable.name,
          firstRun?.series.find((series) => series.name === variable.name)
            ?.color,
        );
      }
    }
    this.updateChartEditorResult(resultId, {
      variables: result.variables.map((variable) => ({
        ...variable,
        selected: names.has(variable.name),
      })),
    });
    this.chartEditorHasChanges = true;
    this.chartSaveMessage = null;
    void this.renderZoomedChart();
  }

  @action applyOverviewGroup(group: OutputGroup) {
    const available = new Set(this.overviewOutputNames);
    this.enabledOverviewOutputs = group.variables.filter((name) =>
      available.has(name),
    );
    this.renderStoredChartCards();
  }

  // The editor entry the zoomed chart was opened from.
  get chartEditorOriginId() {
    if (this.zoomedChartContext === 'live') return LIVE_CHART_EDITOR_RESULT_ID;
    return this.zoomedChartContext === 'stored'
      ? (this.selectedStoredResult?.id ?? null)
      : null;
  }

  get zoomedChartTitle() {
    const saved = this.savedCharts.find(
      (chart) => chart.id === this.zoomedSavedChartId,
    );
    if (saved) return saved.name;
    return (
      this.filteredStoredChartCards.find(
        (card) => card.id === this.zoomedStoredCardId,
      )?.title ?? this.intl.t('components.simulate_modal.title')
    );
  }

  @action async openStoredCardZoom(cardId: string) {
    this.zoomedStoredCardId = cardId;
    await this.openChartZoom('stored');
  }

  @action toggleChartEditorSidebar() {
    this.isChartEditorSidebarOpen = !this.isChartEditorSidebarOpen;
    if (this.isChartEditorSidebarOpen && !this.isChartEditorPrepared) {
      this.isChartEditorPrepared = true;
      void this.prepareChartEditorResults(this.chartEditorLoadToken);
    }
  }

  @action toggleChartEditorVariable(resultId: string, variableName: string) {
    const result = this.chartEditorResults.find(
      (candidate) => candidate.id === resultId,
    );
    const wasSelected = result?.variables.find(
      (variable) => variable.name === variableName,
    )?.selected;
    if (wasSelected) {
      // Free the color for whatever gets added next.
      this.chartEditorColors.delete(
        this.chartEditorColorKey(resultId, variableName),
      );
    } else {
      this.assignChartEditorColor(
        resultId,
        variableName,
        this.chartEditorRuns
          .get(resultId)?.[0]
          ?.series.find((series) => series.name === variableName)?.color,
      );
    }
    this.chartEditorResults = this.chartEditorResults.map((result) =>
      result.id === resultId
        ? {
            ...result,
            variables: result.variables.map((variable) =>
              variable.name === variableName
                ? { ...variable, selected: !variable.selected }
                : variable,
            ),
          }
        : result,
    );
    this.chartEditorHasChanges = true;
    this.chartSaveMessage = null;
    void this.renderZoomedChart();
  }

  @action changeChartEditorSources(resultId: string, sourceIds: string[]) {
    const ids = new Set(sourceIds);
    this.chartEditorResults = this.chartEditorResults.map((result) =>
      result.id === resultId
        ? {
            ...result,
            // Keep the option order (median, spread, runs) regardless of the
            // order the user clicked them in, so legends stay predictable.
            selectedSourceIds: result.sources
              .filter((source) => ids.has(source.id))
              .map((source) => source.id),
          }
        : result,
    );
    this.chartEditorHasChanges = true;
    this.chartSaveMessage = null;
    void this.renderZoomedChart();
  }

  @action async handleStoredCardZoomKeydown(
    cardId: string,
    event: KeyboardEvent,
  ) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    await this.openStoredCardZoom(cardId);
  }

  tabNameToChartOptionByIndex = {
    [TabName.TimeSeries]: this.getTimeseriesChartOptionByIndex,
    [TabName.ScatterPlot]: this.getScatterPlotChartOptionByIndex,
  };

  tabNameToDatasetFunction = {
    [TabName.TimeSeries]: this.getTimeSeriesDataset,
    [TabName.ScatterPlot]: this.getScatterPlotDataset,
  };

  constructor(owner: unknown, args: any) {
    super(owner, args);
    this.eventBus.on(
      'scenario-value-changed',
      this.restartSimulationIfAutomatic,
    );

    this.storeEventEmitter.on(
      'node',
      'created',
      this.restartSimulationIfAutomatic,
    );
    this.storeEventEmitter.on(
      'node',
      'updated',
      this.restartSimulationIfAutomatic,
    );
    this.storeEventEmitter.on(
      'node',
      'deleted',
      this.restartSimulationIfAutomatic,
    );

    this.storeEventEmitter.on(
      'edge',
      'created',
      this.restartSimulationIfAutomatic,
    );
    this.storeEventEmitter.on(
      'edge',
      'updated',
      this.restartSimulationIfAutomatic,
    );
    this.storeEventEmitter.on(
      'edge',
      'deleted',
      this.restartSimulationIfAutomatic,
    );
  }

  get ALLOW_SERVER_SIDE_SIMULATION() {
    return config.APP.ALLOW_SERVER_SIDE_SIMULATION;
  }

  get maxDeviationCount() {
    return MAX_DEVIATION_COUNT;
  }

  // Results saved under an earlier, higher ceiling stay readable but cannot
  // grow any further; the backend rejects such runs as well.
  get isStoredBatchFull() {
    return this.storedBatchDatasets.length >= MAX_DEVIATION_COUNT;
  }

  get isAnimationFinished() {
    return this.animationCursor >= 100;
  }

  get simulationEndTime() {
    return this.args.model.timeStart + this.args.model.timeLength;
  }

  get hasError() {
    return !!this.simulationError;
  }

  get resultsPages() {
    return Math.max(1, Math.ceil(this.resultsCount / this.resultsPageSize));
  }

  get formattedRemainingTime() {
    const seconds = Math.max(0, Math.ceil(this.estimatedRemainingMs / 1000));
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes} min ${seconds % 60} s`;
  }

  get hasBatchEstimate() {
    return this.completedSimulations > 0;
  }

  get batchProgressPercent() {
    if (!this.totalSimulations) return 0;
    return Math.min(
      100,
      Math.round((this.completedSimulations / this.totalSimulations) * 100),
    );
  }

  get batchProgressTarget() {
    return document.body;
  }

  @action
  setBatchProgressBarWidth(element: HTMLElement) {
    element.style.width = `${this.batchProgressPercent}%`;
  }

  get batchRunOptions() {
    return this.batchResults.map((_, index) => index + 1);
  }

  get storedBatchRunOptions() {
    return this.storedBatchDatasets.map((_, index) => index + 1);
  }

  get showsResultsList() {
    return this.resultsCount > 1 && !this.isResultsListCollapsed;
  }

  get resultPayload():
    | (SimulationResult & {
        batchResults?: SimulationResult[];
        batchScenarios?: Record<string, number>[];
      })
    | null
    | undefined {
    if (!this.simulationResult || this.batchResults.length <= 1) {
      return this.simulationResult;
    }
    return {
      ...this.batchResults[0]!,
      batchResults: this.batchResults,
      batchScenarios: this.batchScenarios,
    };
  }

  @cached
  get _isSimulationPossible() {
    const promise = async () => {
      const nodes = await this.args.model.nodes;
      const filteredNodes = nodes.filter((item) => item.isOutputParameter);
      return filteredNodes && filteredNodes.length > 0;
    };
    return new TrackedAsyncData(promise());
  }

  @cached
  get isSimulationPossible() {
    if (this._isSimulationPossible.isPending) {
      return true;
    } else {
      return this._isSimulationPossible.value;
    }
  }

  get inMemoryScenario(): Map<string, number> {
    // from the store get the current default scenario
    const defaultScenario = this.store
      .peekAll<Scenario>('scenario')
      .find((item) => {
        return (
          item.modelsVersions.id == this.args.model.id && item.isDefault == true
        );
      }) as Scenario;

    if (!defaultScenario) {
      return new Map<string, number>();
    }

    const scenarioValues = this.store
      .peekAll<ScenariosValue>('scenarios-value')
      .filter((item) => {
        return item.scenarios.id == defaultScenario.id;
      });

    const scenarioNodeValueMap = scenarioValues.reduce((acc, item) => {
      acc.set(item.nodes.id!, Number(item.value));
      return acc;
    }, new Map<string, number>());

    return scenarioNodeValueMap;
  }

  @action
  onOpen() {
    this.floatingToolbarDropdownManager.onOpen('simulateModal');
    this.show = true;
    this.simulationTask.perform();
    return this.show;
  }

  @action
  onClose() {
    const canClose =
      !this.floatingToolbarDropdownManager.isSimulateDropdownPinned;

    if (canClose) {
      this.show = false;
    }
    return canClose;
  }

  @action
  async toggleClientSideCalculation(value: boolean) {
    this.isClientSideCalculation = value;
    await this.restartSimulationIfAutomatic();
  }

  @action isTabActive(tabName: TabName) {
    return this.activeTab === tabName;
  }

  @action isChartModeActive(chartMode: ChartMode) {
    return this.chartMode === chartMode;
  }

  @action isScatterViewActive(view: ScatterView) {
    return this.scatterView === view;
  }

  @action switchScatterView(view: ScatterView) {
    this.scatterView = view;
  }

  get isScatterMapShown() {
    return (
      this.activeTab === TabName.ScatterPlot &&
      this.scatterView === ScatterView.Map
    );
  }

  // The live result's current time step with tracked agents, for the map.
  get liveScatterView() {
    if (this.activeTab !== TabName.ScatterPlot) return null;
    const dataset = this.currentDataset as ScatterPlotDataset | null;
    return dataset ? this.scatterViewOf(dataset, this.scatterStepIndex) : null;
  }

  // Agents of the shown scatter result that can be tracked.
  get liveAgentGroups() {
    if (this.activeTab !== TabName.ScatterPlot) return [];
    return (
      (this.currentDataset as ScatterPlotDataset | null)?.agentGroups ?? []
    );
  }

  get storedAgentGroups() {
    if (this.activeTab !== TabName.ScatterPlot) return [];
    return (
      (this.storedCurrentDataset as ScatterPlotDataset | null)?.agentGroups ??
      []
    );
  }

  private scatterViewOf(dataset: ScatterPlotDataset, index: number) {
    return buildScatterView(
      dataset.series,
      index,
      this.trackedAgents,
      dataset.agentGroups ?? [],
      { onlyTracked: this.showOnlyTrackedAgents, trails: this.showAgentTrails },
    );
  }

  @action
  async toggleTrackedAgent(key: string) {
    this.trackedAgents = this.trackedAgents.includes(key)
      ? this.trackedAgents.filter((tracked) => tracked !== key)
      : [...this.trackedAgents, key];
    await this.redrawScatterCharts();
  }

  @action
  async clearTrackedAgents() {
    this.trackedAgents = [];
    await this.redrawScatterCharts();
  }

  @action
  async toggleOnlyTrackedAgents() {
    this.showOnlyTrackedAgents = !this.showOnlyTrackedAgents;
    await this.redrawScatterCharts();
  }

  @action
  async toggleAgentTrails() {
    this.showAgentTrails = !this.showAgentTrails;
    await this.redrawScatterCharts();
  }

  // The map follows the tracking state by itself; echarts charts are redrawn.
  private async redrawScatterCharts() {
    if (this.activeTab !== TabName.ScatterPlot) return;
    if (this.resultsOpen && this.storedCurrentDataset) {
      this.seekStoredStep(this.storedScatterStepIndex);
    }
    if (this.currentDataset) await this.updateDatasetFromAnimationCursor();
    if (this.isChartZoomOpen && !this.zoomedStoredCardId) {
      await this.renderZoomedChart();
    }
  }

  // Time step the live result's chart/map currently shows.
  get liveStepIndex() {
    return this.currentDataset
      ? this.getDatasetIndex(this.currentDataset.times)
      : 0;
  }

  // Moves the live result to one time step; a running animation continues
  // from there.
  @action
  async seekLiveStep(index: number) {
    if (!this.currentDataset) return;
    const lastIndex = this.currentDataset.times.length - 1;
    this.animationCursor = lastIndex > 0 ? (index / lastIndex) * 100 : 100;
    await this.updateDatasetFromAnimationCursor();
  }

  // The stored result's selected time step with tracked agents, for the map.
  get storedScatterView() {
    if (this.activeTab !== TabName.ScatterPlot) return null;
    const dataset = this.storedCurrentDataset as ScatterPlotDataset | null;
    return dataset
      ? this.scatterViewOf(dataset, this.storedScatterStepIndex)
      : null;
  }

  // Moves the stored scatter chart/map to one time step.
  @action
  seekStoredStep(index: number) {
    const dataset = this.storedCurrentDataset;
    if (!dataset || this.activeTab !== TabName.ScatterPlot) return;
    this.storedScatterStepIndex = index;
    this.storedChart?.setOption(
      this.getScatterPlotChartOptionByIndex(index, dataset),
      { replaceMerge: ['series'] },
    );
  }

  // Step a chart of `dataset` draws: scatter charts show their selected
  // step, time series show the whole run.
  private chartStepIndex(
    dataset: TimeSeriesDataset | ScatterPlotDataset,
    context: 'live' | 'stored',
  ) {
    if (this.activeTab !== TabName.ScatterPlot) {
      return dataset.times.length - 1;
    }
    return context === 'live'
      ? this.scatterStepIndex
      : this.storedScatterStepIndex;
  }

  @action isLiveTabVisible(tabName: TabName) {
    return tabName !== TabName.ScatterPlot || this.showScatterPlotTab;
  }

  @action isStoredTabVisible(tabName: TabName) {
    return tabName !== TabName.ScatterPlot || this.showStoredScatterPlotTab;
  }

  // Scatter plots only make sense for output nodes that carry agent
  // location/state data (Population nodes) or a list of [x, y] points (e.g.
  // OGC coordinates) - hide the tab entirely rather than showing an empty
  // chart for results without any.
  private async isScatterPlotAvailable(
    result: SimulationResult | null | undefined,
  ): Promise<boolean> {
    if (!result) return false;
    for (const [nodeId, value] of Object.entries(result.nodes)) {
      if (toPointData(value.series[0])) {
        return true;
      }
      const node = await this.store.findRecord<Node>('node', nodeId);
      if (node.type === NodeType.Population) {
        return true;
      }
    }
    return false;
  }

  @action
  async switchTab(tabName: TabName) {
    if (this.resultsOpen && this.selectedStoredResult) {
      if (tabName === this.activeTab) return;
      this.activeTab = tabName;
      // The other tab's dataset must not reach this tab's map or slider, and
      // a scatter render still in flight must not draw any more.
      this.storedCurrentDataset = null;
      this.storedRenderId++;
      this.isGeneratingStoredChart = false;
      if (tabName === TabName.TimeSeries) {
        this.disposeStoredCharts();
        await this.prepareStoredChartCards();
      } else if (this.storedChartContainer) {
        await this.renderStoredResult();
      }
      // Otherwise the scatter chart element is about to be inserted, and
      // didInsertStoredChart renders it.
    } else {
      await this.showLiveTab(tabName);
    }
  }

  // Switching tabs only redraws the current result; it neither runs nor saves
  // a new simulation.
  private async showLiveTab(tabName: TabName) {
    const result = this.simulationResult;
    // A run that is about to start or still running draws whatever tab is
    // active once it is done.
    if (!result || this.simulationTask.isRunning) {
      this.activeTab = tabName;
      return;
    }
    const dataset =
      tabName === TabName.TimeSeries && this.batchTimeSeriesDatasets.length > 1
        ? this.createBatchMedianDataset()
        : await this.tabNameToDatasetFunction[tabName](result);
    if (result !== this.simulationResult || this.simulationTask.isRunning) {
      return;
    }
    // Tab and dataset change together, so a running chart animation never
    // draws one tab's dataset with the other tab's chart options.
    this.activeTab = tabName;
    this.currentDataset = dataset;
    this.ensureLiveChart()?.clear();
    await this.updateDatasetFromAnimationCursor();
  }

  @action
  async switchChartMode(chartMode: ChartMode) {
    this.chartMode = chartMode;
    if (this.isChartZoomOpen) {
      // Choosing a line or bar chart leaves the pie chart.
      this.zoomedPie = null;
      this.chartSaveMessage = null;
      await this.renderZoomedChart();
    } else if (this.resultsOpen && this.selectedStoredResult) {
      await this.renderStoredResult();
    } else {
      await this.updateDatasetFromAnimationCursor();
    }
  }

  @action
  async restartSimulation() {
    this.simulationTask.perform();
  }

  // Model and scenario changes only start a run when the model version is set
  // to simulate automatically; otherwise the next run starts from the
  // "Simulate" button.
  @action
  async restartSimulationIfAutomatic() {
    if (this.args.model.autoSimulate) {
      await this.restartSimulation();
    }
  }

  simulationTask = task({ restartable: true }, async () => {
    let isCanceled = true;
    try {
      if (!this.show) {
        isCanceled = false;
        return;
      }
      await timeout(this.DEBOUNCE_MS);

      this.simulationError = undefined;
      this.simulationErrorNode = null;
      this.currentDataset = null;
      this.isPlaying = false;
      this.ensureLiveChart()?.clear();

      await this.simulate();
      this.isCurrentResultSaved = false;

      this.batchTimeSeriesDatasets =
        this.batchResults.length > 1
          ? await Promise.all(
              this.batchResults.map((result) =>
                this.getTimeSeriesDataset(result),
              ),
            )
          : [];

      // Client-side batches are persistent simulation sessions. Save only
      // after every run has completed so the database never receives a
      // partial batch when a worker fails or is superseded.
      if (this.batchResults.length > 0) {
        await this.saveCurrentResult();
      }

      this.showScatterPlotTab = await this.isScatterPlotAvailable(
        this.simulationResult,
      );
      if (this.activeTab === TabName.ScatterPlot && !this.showScatterPlotTab) {
        this.activeTab = TabName.TimeSeries;
      }

      this.currentDataset = await this.tabNameToDatasetFunction[
        this.activeTab
      ]?.(this.simulationResult!);
      if (
        this.activeTab === TabName.TimeSeries &&
        this.batchTimeSeriesDatasets.length > 1
      ) {
        this.currentDataset = this.createBatchMedianDataset();
      }

      // Created only now, after the last await, so it lands in the element
      // the panel shows at this moment (it is replaced on every open).
      this.ensureLiveChart();

      this.animationCursor = 0;
      this.startAnimation();
      isCanceled = false;
    } catch (e: any) {
      // A stale run's own batch worker was terminated by a newer one that
      // superseded it (see cancelRunningSimulationBatch) - that newer run is
      // already in charge of the chart/error state, so this instance has
      // nothing left to do.
      if (e?.name === 'SimulationBatchCanceled') {
        return;
      }
      this.simulationError = e;
      if (e.name === 'SimulationError') {
        if (e.data?.nodeId) {
          this.simulationErrorNode = this.store.peekRecord<Node>(
            'node',
            e.data.nodeId,
          );
        }
      } else {
        console.error(e);
      }
      this.ensureLiveChart()?.clear();
      return;
    } finally {
      if (isCanceled) {
        console.debug('Simulation task was canceled');
      }
    }
  });

  calculateNextAnimationCursor() {
    this.animationCursor =
      Number(this.animationCursor) + 0.01 * this.speed * BASE_SPEED;
  }

  startAnimation() {
    if (!this.isPlaying) {
      this.isPlaying = true;
      requestAnimationFrame(this.animateChart.bind(this));
    }
  }

  animateChart() {
    if (this.isPlaying && this.animationCursor < 100) {
      this.calculateNextAnimationCursor();
      this.updateDatasetFromAnimationCursor();
      requestAnimationFrame(this.animateChart.bind(this));
    } else {
      // still playing? then we reached the end
      if (this.isPlaying) {
        // ensure we are at the end, no matter what float math says
        this.animationCursor = 100;
        this.updateDatasetFromAnimationCursor();
        this.isPlaying = false;
      }
    }
  }

  @action
  async didInsertChartContainer(element: HTMLElement) {
    this.chartContainer = element;
  }

  // The live chart for the panel's current chart element: reused while that
  // element stays, created anew after the panel was closed and reopened.
  private ensureLiveChart() {
    const container = this.chartContainer;
    if (!container) return undefined;
    if (this.chart && !this.chart.isDisposed()) {
      if (this.chart.getDom() === container) return this.chart;
      this.chart.dispose();
    }
    this.chart =
      echarts.getInstanceByDom(container) ??
      echarts.init(container, null, { height: 400, width: 'auto' });
    return this.chart;
  }

  // Closing the panel removes its chart element; the next open inserts a new
  // one, so the chart drawn into this one is disposed with it.
  @action
  willDestroyChartContainer(element: HTMLElement) {
    const chart = echarts.getInstanceByDom(element);
    if (chart && this.chart === chart) this.chart = undefined;
    chart?.dispose();
    if (this.chartContainer === element) this.chartContainer = undefined;
  }

  @action
  async simulate() {
    const nodeValuesMap = this.inMemoryScenario;
    const simulatedScenario = {
      values: Object.fromEntries(nodeValuesMap),
      preset: this.scenarioSelection.activePresetFor(this.args.model.id!),
    };

    if (this.isClientSideCalculation) {
      this.batchResults = await this.runSimulationBatch(
        clampDeviationCount(this.deviationCount),
        Object.fromEntries(nodeValuesMap),
      );
      const scenario = Object.fromEntries(nodeValuesMap);
      this.batchScenarios = this.batchResults.map(() => ({ ...scenario }));
      this.selectedBatchRun = -1;
      this.simulationResult = this.batchResults[0] ?? null;
      this.simulatedScenario = simulatedScenario;
    } else {
      this.cancelRunningSimulationBatch();
      this.batchResults = [];
      this.batchScenarios = [];
      this.batchTimeSeriesDatasets = [];
      this.simulationResult = (await this.feathers.app
        .service('models')
        .simulate({
          id: this.args.model.id!,
          nodeIdToParameterValueMap: Object.fromEntries(nodeValuesMap),
        })) as any;
      this.simulatedScenario = simulatedScenario;
    }
  }

  // Cancels whatever batch is currently in flight (if any) and makes sure
  // its Promise actually settles instead of being left to hang forever -
  // worker.terminate() alone never fires onmessage/onerror, so without this
  // the caller that's still awaiting the old runSimulationBatch() call would
  // be stuck permanently.
  private cancelRunningSimulationBatch() {
    if (!this.simulationWorker) return;
    this.simulationWorker.terminate();
    this.simulationWorker = undefined;
    this.simulationWorkerReject?.(
      Object.assign(
        new Error('Simulation batch was superseded by a newer run.'),
        {
          name: 'SimulationBatchCanceled',
        },
      ),
    );
    this.simulationWorkerReject = undefined;
    this.isBatchRunning = false;
  }

  private async runSimulationBatch(
    runCount: number,
    scenario: Record<string, number>,
  ): Promise<SimulationResult[]> {
    this.cancelRunningSimulationBatch();
    // Set synchronously (before the snapshot await below) so a second call
    // made from another click handler before this one resumes sees the flag
    // already flipped, instead of both calls racing past the isBatchRunning
    // guard in addRunToStoredBatch/elsewhere.
    this.isBatchRunning = true;
    this.completedSimulations = 0;
    this.totalSimulations = runCount;
    this.estimatedRemainingMs = 0;
    const snapshot = await this.createSimulationSnapshot();

    return new Promise((resolve, reject) => {
      const worker = new Worker(
        new URL('../../workers/simulation-batch.ts', import.meta.url),
        { type: 'module' },
      );
      this.simulationWorker = worker;
      this.simulationWorkerReject = reject;
      const cleanUp = () => {
        worker.terminate();
        if (this.simulationWorker === worker) {
          this.simulationWorker = undefined;
          this.simulationWorkerReject = undefined;
        }
        this.isBatchRunning = false;
      };

      worker.onmessage = (
        event: MessageEvent<SimulationBatchWorkerMessage>,
      ) => {
        const message = event.data;
        if (message.type === 'progress') {
          this.completedSimulations = message.completed;
          this.totalSimulations = message.total;
          this.estimatedRemainingMs = message.estimatedRemainingMs;
          return;
        }
        cleanUp();
        if (message.type === 'complete') {
          resolve(message.results);
          return;
        }
        reject(
          Object.assign(new Error(message.error.message), {
            name: message.error.name,
            data: message.error.data,
            stack: message.error.stack,
          }),
        );
      };
      worker.onerror = (event) => {
        cleanUp();
        reject(new Error(event.message));
      };
      worker.postMessage({
        type: 'start',
        modelVersionId: this.args.model.id!,
        scenario,
        runCount,
        snapshot,
      });
    });
  }

  /**
   * The canvas already loaded this complete model version. Supplying that
   * snapshot keeps a simulation local and prevents a large imported sub-model
   * from issuing many sequential Socket.IO reads.
   */
  private async createSimulationSnapshot() {
    const nodeModels = await this.args.model.nodes;
    const edgeModels = await this.args.model.edges;
    const nodes = nodeModels.map((node) => ({
      id: node.id!,
      modelsVersionsId: this.args.model.id!,
      type: node.type,
      name: node.name,
      description: node.description,
      data: node.data,
      position: node.position,
      width: node.width,
      height: node.height,
      parentId: node.parent?.id || null,
      ghostParentId: node.ghostParent?.id || null,
      isParameter: node.isParameter,
      isOutputParameter: node.isOutputParameter,
      parameterType: node.parameterType,
      parameterMin: node.parameterMin,
      parameterMax: node.parameterMax,
      parameterStep: node.parameterStep,
      parameterOptions: node.parameterOptions,
    }));
    const edges = edgeModels.map((edge) => ({
      id: edge.id!,
      modelsVersionsId: this.args.model.id!,
      type: edge.type,
      sourceId: edge.source.id,
      targetId: edge.target.id,
      sourceHandle: edge.sourceHandle,
      targetHandle: edge.targetHandle,
      points: edge.points,
    }));

    const modelVersion = {
      id: this.args.model.id!,
      timeUnits: this.args.model.timeUnits,
      timeStart: this.args.model.timeStart,
      timeStep: this.args.model.timeStep,
      timeLength: this.args.model.timeLength,
      algorithm: this.args.model.algorithm,
      globals: this.args.model.globals,
    };

    return JSON.parse(JSON.stringify({ modelVersion, nodes, edges }));
  }

  @action
  async saveCurrentResult() {
    if (!this.simulationResult || this.isSavingResult) return;
    this.isSavingResult = true;
    try {
      const name =
        this.simulationName.trim() || `Simulation ${this.resultsCount + 1}`;
      const simulated = this.simulatedScenario;
      await (this.feathers.app.service('models') as any).saveSimulationResult({
        modelsVersionsId: this.args.model.id!,
        ...(simulated?.preset
          ? {
              scenariosId: simulated.preset.id,
              scenarioName: simulated.preset.name,
            }
          : {}),
        name,
        scenario:
          simulated?.values ?? Object.fromEntries(this.inMemoryScenario),
        result: this.resultPayload,
      });
      this.isCurrentResultSaved = true;
      this.simulationNameWasEdited = false;
      await this.loadStoredResults(false);
    } finally {
      this.isSavingResult = false;
    }
  }

  @action
  updateSimulationName(event: Event) {
    this.simulationName = (event.target as HTMLInputElement).value;
    this.simulationNameWasEdited = true;
  }

  @action
  updateDeviationCount(event: Event) {
    this.deviationCount = clampDeviationCount(
      (event.target as HTMLInputElement).value,
    );
  }

  @action
  async loadStoredResults(selectFirst = true) {
    const isInitialLoad = !this.initialResultsLoadStarted;
    this.initialResultsLoadStarted = true;
    if (isInitialLoad) {
      this.initialResultsProgressTimer = setTimeout(() => {
        if (!this.isDestroying && !this.isDestroyed)
          this.showInitialResultsProgress = true;
      }, 3000);
    }
    this.pendingStoredResultsLoads++;
    try {
      const skip = (this.resultsPage - 1) * this.resultsPageSize;
      const response = await (
        this.feathers.app.service('models') as any
      ).findSimulationResults({
        modelsVersionsId: this.args.model.id!,
        $skip: skip,
        $limit: isInitialLoad ? 1 : this.resultsPageSize,
      });
      if (isInitialLoad) {
        this.initialResultsTotal = Math.min(
          this.resultsPageSize,
          Math.max(0, response.total - skip),
        );
        this.initialResultsLoaded = response.data.length;
        const remaining = await Promise.all(
          Array.from(
            {
              length: Math.max(
                0,
                this.initialResultsTotal - response.data.length,
              ),
            },
            async (_, index) => {
              const page = await (
                this.feathers.app.service('models') as any
              ).findSimulationResults({
                modelsVersionsId: this.args.model.id!,
                $skip: skip + index + 1,
                $limit: 1,
              });
              if (!this.isDestroying && !this.isDestroyed)
                this.initialResultsLoaded += page.data.length;
              return page.data;
            },
          ),
        );
        response.data = [...response.data, ...remaining.flat()];
      }
      if (this.isDestroying || this.isDestroyed) return;
      this.storedResults = response.data.map(
        (result: Omit<StoredSimulationResult, 'displayCreatedAt'>) => ({
          ...result,
          displayCreatedAt: new Intl.DateTimeFormat('de-DE', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })
            .format(new Date(result.createdAt))
            .replace(',', ''),
        }),
      );
      this.resultsCount = response.total;
      if (!this.simulationNameWasEdited) {
        this.simulationName = `Simulation ${this.resultsCount + 1}`;
      }
      if (selectFirst && this.storedResults.length) {
        await this.selectStoredResult(this.storedResults[0]!);
      }
    } finally {
      if (isInitialLoad) {
        clearTimeout(this.initialResultsProgressTimer);
        this.initialResultsProgressTimer = undefined;
        if (!this.isDestroying && !this.isDestroyed)
          this.showInitialResultsProgress = false;
      }
      this.pendingStoredResultsLoads--;
    }
  }

  @action
  async openStoredResults() {
    this.resultsOpen = true;
    this.resultsPage = 1;
    this.isResultsListCollapsed = false;
    void this.loadChartSettings();
    await this.loadStoredResults();
  }

  @action toggleResultsList() {
    this.isResultsListCollapsed = !this.isResultsListCollapsed;
    scheduleOnce('afterRender', this, this.resizeStoredCharts);
  }

  private resizeStoredCharts() {
    if (this.isDestroying || this.isDestroyed || !this.resultsOpen) return;
    const charts = new Set(this.storedCharts.values());
    if (this.storedChart) charts.add(this.storedChart);
    for (const chart of charts) {
      if (!chart.isDisposed()) chart.resize();
    }
  }

  @action closeStoredResults() {
    if (this.zoomedChartContext === 'stored') {
      this.closeChartZoom();
    }
    for (const chart of this.savedCardCharts.values()) chart.dispose();
    this.savedCardCharts.clear();
    this.resultsOpen = false;
    this.selectedStoredResult = null;
    this.storedRenderId++;
    this.isGeneratingStoredChart = false;
    this.showStoredScatterPlotTab = false;
    this.storedSeriesColorOverrides = {};
    this.disposeStoredCharts();
    this.storedChart = undefined;
    this.storedChartContainer = undefined;
    this.storedCurrentDataset = null;
    this.storedChartCards = [];
    this.storedBatchDatasets = [];
  }

  private disposeStoredCharts() {
    for (const chart of this.storedCharts.values()) chart.dispose();
    this.storedCharts.clear();
  }

  // The stored scatter chart's own element. Time-series cards never set
  // storedChartContainer, so a scatter render can't land in a card that is
  // about to be removed.
  @action
  async didInsertStoredChart(element: HTMLElement) {
    this.storedChartContainer = element;
    if (this.selectedStoredResult) await this.renderStoredResult();
  }

  // Ember runs this after the next view's elements are inserted (e.g. the
  // time-series cards), so it only clears what still belongs to `element`.
  @action
  willDestroyStoredChart(element: HTMLElement) {
    const chart = echarts.getInstanceByDom(element);
    if (chart && this.storedChart === chart) this.storedChart = undefined;
    chart?.dispose();
    if (this.storedChartContainer === element) {
      this.storedChartContainer = undefined;
    }
  }

  @action
  didInsertStoredChartCard(element: HTMLElement) {
    const card = this.storedChartCards.find(
      (candidate) => candidate.id === element.dataset['chartId'],
    );
    if (!card) return;
    this.storedCharts.get(card.id)?.dispose();
    const chart = echarts.init(element);
    this.storedCharts.set(card.id, chart);
    if (card.id === 'all') {
      this.storedChart = chart;
    }
    chart.setOption(this.getStoredCardOption(card));
  }

  @action
  willDestroyStoredChartCard(element: HTMLElement) {
    const id = element.dataset['chartId'];
    if (!id) return;
    const chart = this.storedCharts.get(id);
    // A replacement card may already have registered a new chart with this ID.
    if (chart?.getDom() !== element) return;
    chart.dispose();
    this.storedCharts.delete(id);
    if (this.storedChart === chart) {
      this.storedChart = undefined;
    }
  }

  @action
  async selectStoredResult(result: StoredSimulationResult) {
    // Chart cards are keyed by their stable IDs in the template. When two
    // results contain the same outputs, Ember reuses those DOM elements and
    // does not run didInsertStoredChartCard again. Keep their ECharts
    // instances alive here and update them once the new datasets are ready;
    // removed cards are still disposed by willDestroyStoredChartCard.
    this.activeStoredRun = 0;
    this.storedExtendedTab = 'inputs';
    this.enabledOverviewOutputs = [];
    this.overviewOutputsInitialized = false;
    this.overviewOutputColors = {};
    this.storedChartSearch = '';
    this.selectedStoredResult = result;
    this.showStoredExtendedFunctions = false;
    this.storedMedianColor = '#5470c6';
    this.storedTunnelColor = '#5470c6';
    this.storedRunColors = {};
    await this.prepareStoredParameterInputs();
    this.storedSeriesColorOverrides = {};
    this.showStoredScatterPlotTab = await this.isScatterPlotAvailable(
      result.result,
    );
    if (
      this.activeTab === TabName.ScatterPlot &&
      !this.showStoredScatterPlotTab
    ) {
      this.activeTab = TabName.TimeSeries;
    }
    if (this.activeTab === TabName.TimeSeries) {
      await this.prepareStoredChartCards();
    } else if (this.storedChartContainer) {
      await this.renderStoredResult();
    }
  }

  private async prepareStoredParameterInputs() {
    // Capture which result this call is for so that if the user selects a
    // different result before these async node lookups resolve, this now-
    // stale call doesn't overwrite the newer selection's parameter inputs.
    const target = this.selectedStoredResult;
    if (!target) return;
    const inputs = await Promise.all(
      Object.entries(target.scenario).map(async ([nodeId, value]) => {
        const node = await this.store.findRecord<Node>('node', nodeId);
        return {
          nodeId,
          name: node.name,
          value,
          min: node.parameterMin,
          max: node.parameterMax,
          step: node.parameterStep,
        };
      }),
    );
    if (this.selectedStoredResult !== target) return;
    this.storedParameterInputs = inputs;
  }

  private async prepareStoredChartCards() {
    // Same staleness guard as prepareStoredParameterInputs - the dataset
    // build below awaits per-node lookups, so a newer selection can finish
    // first; without this check, this call would then overwrite the newer
    // selection's chart cards with data for the result it isn't showing.
    const target = this.selectedStoredResult;
    if (!target) return;
    this.isGeneratingStoredChart = true;
    try {
      const storedBatchDatasets = await this.getRunDatasets(target.result);
      // Switching to the scatter tab meanwhile makes the cards obsolete, and
      // their overview would replace the scatter dataset.
      if (
        this.selectedStoredResult !== target ||
        this.activeTab !== TabName.TimeSeries
      ) {
        return;
      }

      this.storedBatchDatasets = storedBatchDatasets;
      if (!this.overviewOutputsInitialized) {
        this.enabledOverviewOutputs =
          storedBatchDatasets[0]?.series.map((series) => series.name) ?? [];
        this.overviewOutputsInitialized = true;
      }
      this.selectedStoredBatchRuns = [0];
      const overview = this.createBatchMedianDataset(this.storedBatchDatasets);
      this.storedCurrentDataset = overview;
      this.storedChartCards = [
        {
          id: 'all',
          title: this.intl.t('components.simulate_modal.all_outputs'),
          dataset: overview,
        },
        ...overview.series.map((series, index) => ({
          id: `output-${index}`,
          title: series.name,
          dataset: { times: overview.times, series: [series] },
        })),
      ];
      // Existing keyed card elements are reused when switching results, so
      // explicitly apply the freshly prepared datasets to their charts.
      this.renderStoredChartCards();
      this.renderSavedChartCards();
    } finally {
      if (
        this.selectedStoredResult === target &&
        this.activeTab === TabName.TimeSeries
      ) {
        this.isGeneratingStoredChart = false;
      }
    }
  }

  private getStoredBatchChartOption(dataset: TimeSeriesDataset) {
    const chartSeries = dataset.series.flatMap((medianSeries, seriesIndex) => {
      const medianColor = this.storedMedianColor;
      const lower = medianSeries.data.map((_, timeIndex) =>
        this.quantile(
          this.getBatchSeriesValues(
            medianSeries.name,
            timeIndex,
            this.storedBatchDatasets,
          ),
          0.1,
        ),
      );
      const upper = medianSeries.data.map((_, timeIndex) =>
        this.quantile(
          this.getBatchSeriesValues(
            medianSeries.name,
            timeIndex,
            this.storedBatchDatasets,
          ),
          0.9,
        ),
      );
      const stack = `stored-tunnel-${seriesIndex}`;

      return [
        ...(this.showStoredTunnel
          ? [
              {
                name: `${medianSeries.name}-tunnel-base`,
                type: 'line',
                stack,
                stackStrategy: 'all',
                data: lower,
                symbol: 'none',
                lineStyle: { opacity: 0 },
                areaStyle: { opacity: 0 },
                tooltip: { show: false },
                silent: true,
              },
              {
                name: `${medianSeries.name}-tunnel-range`,
                type: 'line',
                stack,
                stackStrategy: 'all',
                data: upper.map(
                  (value, timeIndex) => value - lower[timeIndex]!,
                ),
                symbol: 'none',
                lineStyle: { opacity: 0 },
                areaStyle: { color: this.storedTunnelColor, opacity: 0.18 },
                tooltip: { show: false },
                silent: true,
              },
            ]
          : []),
        ...(this.showStoredMedian
          ? [
              {
                ...medianSeries,
                type: 'line',
                symbol: 'circle',
                symbolSize: 4,
                lineStyle: { color: medianColor, width: 2 },
                itemStyle: { color: medianColor },
              },
            ]
          : []),
        ...this.selectedStoredBatchRuns.flatMap((runIndex) => {
          const selectedSeries = this.storedBatchDatasets[
            runIndex
          ]?.series.find((candidate) => candidate.name === medianSeries.name);
          if (!selectedSeries) return [];
          const runColor =
            this.storedRunColors[runIndex] ??
            DEFAULT_CHART_COLOR_PALETTE[
              (runIndex + 2) % DEFAULT_CHART_COLOR_PALETTE.length
            ]!;
          return [
            {
              name: `${medianSeries.name} – Simulation ${runIndex + 1}`,
              type: 'line',
              data: selectedSeries.data,
              symbol: 'circle',
              symbolSize: 4,
              lineStyle: { color: runColor, width: 2, type: 'dashed' },
              itemStyle: { color: runColor },
            },
          ];
        }),
      ];
    });

    return {
      grid: { left: 48, right: 18, top: 18, bottom: 42 },
      xAxis: { type: 'category', data: dataset.times },
      yAxis: { type: 'value', scale: this.useStoredTightYAxis },
      tooltip: { trigger: 'item' },
      animation: false,
      series: chartSeries,
    };
  }

  private getStoredCardOption(card: StoredChartCard) {
    if (card.id !== 'all') return this.getStoredBatchChartOption(card.dataset);
    const dataset = this.storedBatchDatasets[this.activeStoredRun];
    return {
      grid: { left: 48, right: 18, top: 18, bottom: 42 },
      xAxis: { type: 'category', data: dataset?.times ?? [] },
      yAxis: { type: 'value', scale: this.useStoredTightYAxis },
      tooltip: { trigger: 'item' },
      animation: false,
      series: (dataset?.series ?? [])
        .filter((series) => this.enabledOverviewOutputs.includes(series.name))
        .map((series) => ({
          ...series,
          type: 'line',
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: {
            color: this.overviewOutputOptions.find(
              (output) => output.name === series.name,
            )?.color,
          },
          itemStyle: {
            color: this.overviewOutputOptions.find(
              (output) => output.name === series.name,
            )?.color,
          },
        })),
    };
  }

  // Shared by the run chip's right-click and its activate button.
  @action activateStoredRun(runIndex: number, event: Event) {
    event.preventDefault();
    this.activeStoredRun = runIndex;
    this.renderStoredChartCards();
  }

  private renderStoredChartCards() {
    for (const card of this.storedChartCards) {
      this.storedCharts
        .get(card.id)
        ?.setOption(this.getStoredCardOption(card), {
          replaceMerge: ['series'],
        });
    }
  }

  @action toggleStoredMedian() {
    this.showStoredMedian = !this.showStoredMedian;
    this.renderStoredChartCards();
  }

  @action toggleStoredTunnel() {
    this.showStoredTunnel = !this.showStoredTunnel;
    this.renderStoredChartCards();
  }

  @action toggleStoredBatchRun(runIndex: number) {
    this.selectedStoredBatchRuns = this.selectedStoredBatchRuns.includes(
      runIndex,
    )
      ? this.selectedStoredBatchRuns.filter((index) => index !== runIndex)
      : [...this.selectedStoredBatchRuns, runIndex].sort((a, b) => a - b);
    this.renderStoredChartCards();
  }

  @action isStoredBatchRunSelected(runIndex: number) {
    return this.selectedStoredBatchRuns.includes(runIndex);
  }

  @action toggleStoredExtendedFunctions() {
    this.showStoredExtendedFunctions = !this.showStoredExtendedFunctions;
  }

  @action updateStoredParameter(nodeId: string, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.storedParameterInputs = this.storedParameterInputs.map((input) =>
      input.nodeId === nodeId ? { ...input, value } : input,
    );
  }

  private parseStoredParameter(value: number | string): number {
    const normalized = String(value).trim().replace(',', '.');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) {
      return NaN;
    }
    return Number(normalized);
  }

  get hasInvalidStoredParameters() {
    return this.storedParameterInputs.some(
      ({ value }) => !Number.isFinite(this.parseStoredParameter(value)),
    );
  }

  @action updateStoredMedianColor(event: Event) {
    this.storedMedianColor = (event.target as HTMLInputElement).value;
    this.renderStoredChartCards();
  }

  @action updateStoredTunnelColor(event: Event) {
    this.storedTunnelColor = (event.target as HTMLInputElement).value;
    this.renderStoredChartCards();
  }

  @action updateStoredRunColor(runIndex: number, event: Event) {
    this.storedRunColors = {
      ...this.storedRunColors,
      [runIndex]: (event.target as HTMLInputElement).value,
    };
    this.renderStoredChartCards();
  }

  @action toggleStoredYAxisRange(event: Event) {
    this.useStoredTightYAxis = (event.target as HTMLInputElement).checked;
    this.renderStoredChartCards();
  }

  @action getStoredRunColor(runIndex: number) {
    return (
      this.storedRunColors[runIndex] ??
      DEFAULT_CHART_COLOR_PALETTE[
        (runIndex + 2) % DEFAULT_CHART_COLOR_PALETTE.length
      ]!
    );
  }

  @action
  async addRunToStoredBatch() {
    const target = this.selectedStoredResult;
    if (!target || this.isBatchRunning || this.hasInvalidStoredParameters)
      return;
    if ((target.result.batchResults?.length || 1) >= MAX_DEVIATION_COUNT)
      return;
    const scenario = Object.fromEntries(
      this.storedParameterInputs.map((input) => [
        input.nodeId,
        this.parseStoredParameter(input.value),
      ]),
    );

    let newResult: SimulationResult | undefined;
    try {
      [newResult] = await this.runSimulationBatch(1, scenario);
    } catch (e: any) {
      // A newer simulation superseded this one (e.g. a scenario change
      // elsewhere restarted the live preview mid-run) - nothing to do here,
      // whichever run is now in charge already owns the UI state.
      if (e?.name === 'SimulationBatchCanceled') return;
      throw e;
    }
    // Bail if the user switched to a different stored result while the run
    // above was in flight - applying it to whatever is now selected would
    // silently attach it to the wrong result.
    if (!newResult || this.selectedStoredResult !== target) return;

    // The merge (appending this run to the stored batch) happens server-side,
    // under a row lock, so two concurrent "add run" calls for the same
    // result can't silently overwrite each other the way a client-side
    // read-modify-write would.
    const updated = await (
      this.feathers.app.service('models') as any
    ).addSimulationResultRun({
      id: target.id,
      run: newResult,
      scenario,
    });
    this.resultRunsCache.delete(target.id);
    if (this.selectedStoredResult !== target) return;

    target.result = updated.result;
    await this.prepareStoredChartCards();
    if (this.selectedStoredResult !== target) return;

    this.selectedStoredBatchRuns = [this.storedBatchDatasets.length - 1];
    this.activeStoredRun = this.storedBatchDatasets.length - 1;
    this.renderStoredChartCards();
  }

  private async renderStoredResult() {
    const result = this.selectedStoredResult;
    if (!this.storedChartContainer || !result) return;

    const tabName = this.activeTab;
    const chartContainer = this.storedChartContainer;
    if (tabName === TabName.TimeSeries) return;

    // Inserting the chart element and selecting a result both start a render;
    // only the latest one may draw, or they dispose each other's charts.
    const renderId = ++this.storedRenderId;
    this.isGeneratingStoredChart = true;
    try {
      const dataset = await this.tabNameToDatasetFunction[tabName](
        result.result,
      );
      if (
        renderId !== this.storedRenderId ||
        this.activeTab !== tabName ||
        this.selectedStoredResult !== result ||
        this.storedChartContainer !== chartContainer
      ) {
        return;
      }

      const index = dataset.times.length - 1;
      this.storedScatterStepIndex = index;
      this.storedCurrentDataset = dataset;

      echarts.getInstanceByDom(chartContainer)?.dispose();
      this.storedChart = echarts.init(chartContainer, null, {
        height: 400,
        width: 'auto',
      });
      this.storedChart.setOption(
        this.getScatterPlotChartOptionByIndex(index, dataset),
      );
    } finally {
      if (renderId === this.storedRenderId) {
        this.isGeneratingStoredChart = false;
      }
    }
  }

  @action
  async openChartZoom(context: 'live' | 'stored') {
    if (context === 'live') this.zoomedStoredCardId = null;
    const dataset =
      context === 'live' ? this.currentDataset : this.storedCurrentDataset;
    if (!dataset) return;

    this.resetChartEditorState();
    this.zoomedChartContext = context;
    this.isChartZoomOpen = true;
    void this.loadChartSettings();
    if (this.zoomedChartContainer) await this.renderZoomedChart();
  }

  // Starts the editor afresh for the next chart opened in the zoom.
  private resetChartEditorState() {
    this.isChartEditorSidebarOpen = false;
    this.chartEditorHasChanges = false;
    this.chartEditorResults = [];
    this.chartEditorRuns = new Map();
    this.chartEditorColors = new Map();
    this.chartEditorLoadToken++;
    this.isChartEditorPrepared = false;
    this.zoomedSavedChartId = null;
    this.chartEditorChartName = '';
    this.chartSaveMessage = null;
    this.zoomedPie = null;
    this.piePopover = null;
  }

  // Opens a saved chart, drawn for the stored result shown, in the zoom with
  // its selection loaded into the editor.
  @action
  async openSavedChartZoom(chartId: string) {
    const saved = this.savedCharts.find((chart) => chart.id === chartId);
    if (!saved || !this.selectedStoredResult) return;

    this.resetChartEditorState();
    this.zoomedStoredCardId = null;
    this.zoomedChartContext = 'stored';
    this.zoomedSavedChartId = saved.id;
    this.chartEditorChartName = saved.name;
    this.displayBeforeSavedChart ??= {
      chartMode: this.chartMode,
      tightYAxis: this.useStoredTightYAxis,
    };
    this.chartMode = saved.config.chartMode as ChartMode;
    this.useStoredTightYAxis = !!saved.config.tightYAxis;
    this.isChartZoomOpen = true;

    const loadToken = this.chartEditorLoadToken;
    this.isChartEditorPrepared = true;
    await this.prepareChartEditorResults(loadToken, saved.config);
    if (loadToken !== this.chartEditorLoadToken) return;
    this.chartEditorHasChanges = true;
    if (saved.config.pie) {
      const option = this.getChartEditorOption();
      this.zoomedPie = {
        timeIndex: saved.config.pie.timeIndex,
        times: option.xAxis.data,
        lines: pieLinesFromOption(option),
      };
    }
    await this.renderZoomedChart();
  }

  @action
  async handleSavedChartZoomKeydown(chartId: string, event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    await this.openSavedChartZoom(chartId);
  }

  @action
  async handleChartZoomKeydown(
    context: 'live' | 'stored',
    event: KeyboardEvent,
  ) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    await this.openChartZoom(context);
  }

  @action closeChartZoom() {
    this.zoomedStoredCardId = null;
    this.isChartZoomOpen = false;
    this.zoomedChartContext = null;
    this.resetChartEditorState();
    this.isChartEditorLoading = false;
    // A saved chart's own chart type and y-axis range only applied to it.
    const before = this.displayBeforeSavedChart;
    this.displayBeforeSavedChart = undefined;
    if (
      before &&
      (before.chartMode !== this.chartMode ||
        before.tightYAxis !== this.useStoredTightYAxis)
    ) {
      this.chartMode = before.chartMode;
      this.useStoredTightYAxis = before.tightYAxis;
      this.renderStoredChartCards();
      void this.updateDatasetFromAnimationCursor();
    }
    this.zoomedChartResizeObserver?.disconnect();
    this.zoomedChartResizeObserver = undefined;
    this.zoomedChart?.dispose();
    this.zoomedChart = undefined;
    this.zoomedChartContainer = undefined;
  }

  @action
  async didInsertZoomedChartContainer(element: HTMLElement) {
    this.zoomedChartContainer = element;
    this.zoomedChartResizeObserver?.disconnect();
    this.zoomedChartResizeObserver = new ResizeObserver(
      this.handleZoomedChartResize,
    );
    this.zoomedChartResizeObserver.observe(element);
    await this.renderZoomedChart();
  }

  private handleZoomedChartResize = () => {
    this.zoomedChart?.resize();
  };

  // A new chart instance for the zoom. It is rendered at a higher backing
  // resolution than the small inline charts so the zoomed-in view (and
  // anything exported as PNG from it) stays sharp.
  private createZoomedChart(container: HTMLElement) {
    this.zoomedChart?.dispose();
    const chart = echarts.init(container, null, {
      devicePixelRatio: (window.devicePixelRatio || 1) * 2,
    });
    // On the canvas rather than the series, so a click anywhere in the plot
    // picks the nearest time step, also on lines drawn without symbols.
    chart
      .getZr()
      .on('click', (event) => this.handleZoomedChartClick(chart, event));
    this.zoomedChart = chart;
    return chart;
  }

  // Reuses the zoom's chart instance while it still draws into `container`.
  private ensureZoomedChart(container: HTMLElement) {
    const chart = this.zoomedChart;
    if (chart && !chart.isDisposed() && chart.getDom() === container) {
      return chart;
    }
    return this.createZoomedChart(container);
  }

  private async renderZoomedChart() {
    if (!this.zoomedChartContainer || !this.zoomedChartContext) return;
    // A saved chart draws once its selection is loaded into the editor, not
    // the result's own chart before that.
    if (this.zoomedSavedChartId && !this.chartEditorHasChanges) return;

    const pie = this.zoomedPieSource();
    if (pie) {
      const timeIndex = this.clampPieIndex(pie.lines, pie.times);
      this.ensureZoomedChart(this.zoomedChartContainer).setOption(
        buildPieOption(pieSlicesAt(pie.lines, timeIndex).slices, 'full'),
        { notMerge: true },
      );
      return;
    }

    if (this.chartEditorHasChanges) {
      // Reuse the instance across checkbox toggles instead of re-creating it
      // each time, which flickered; notMerge drops deselected series.
      this.ensureZoomedChart(this.zoomedChartContainer).setOption(
        this.withTightYAxisRange(this.getChartEditorOption()),
        { notMerge: true },
      );
      return;
    }

    if (this.zoomedChartContext === 'stored' && this.zoomedStoredCardId) {
      const card = this.storedChartCards.find(
        (candidate) => candidate.id === this.zoomedStoredCardId,
      );
      if (!card) return;
      this.createZoomedChart(this.zoomedChartContainer).setOption(
        this.getStoredCardOption(card),
      );
      return;
    }

    const dataset =
      this.zoomedChartContext === 'live'
        ? this.currentDataset
        : this.storedCurrentDataset;
    if (!dataset) return;

    this.createZoomedChart(this.zoomedChartContainer);
    const index = this.chartStepIndex(
      dataset,
      this.zoomedChartContext === 'live' ? 'live' : 'stored',
    );
    const optionsByIndex = this.tabNameToChartOptionByIndex[this.activeTab](
      index,
      dataset,
      this.zoomedChartContext === 'stored'
        ? this.storedSeriesColorOverrides
        : undefined,
    );
    this.zoomedChart!.setOption(
      this.activeTab === TabName.TimeSeries
        ? this.withTightYAxisRange(optionsByIndex)
        : optionsByIndex,
    );
  }

  // The lines the zoomed pie chart divides up: the editor's selection once
  // it was edited (so the pie follows it), else the chart it was opened from.
  private zoomedPieSource(): { lines: PieLine[]; times: number[] } | null {
    if (!this.zoomedPie) return null;
    if (this.chartEditorHasChanges) {
      const option = this.getChartEditorOption();
      return { lines: pieLinesFromOption(option), times: option.xAxis.data };
    }
    return { lines: this.zoomedPie.lines, times: this.zoomedPie.times };
  }

  private clampPieIndex(lines: PieLine[], times: number[]) {
    const steps = Math.max(times.length, pieStepCount(lines));
    return Math.min(Math.max(0, this.zoomedPie?.timeIndex ?? 0), steps - 1);
  }

  private pieTimeLabel(times: number[], index: number) {
    return times.length
      ? formatTimeStep(this.intl, times, index, this.args.model.timeUnits)
      : this.intl.t('components.simulate_modal.pie_step', {
          number: index + 1,
        });
  }

  get zoomedPieLabel() {
    const pie = this.zoomedPieSource();
    return pie
      ? this.pieTimeLabel(pie.times, this.clampPieIndex(pie.lines, pie.times))
      : '';
  }

  get zoomedPieStepCount() {
    const pie = this.zoomedPieSource();
    return pie ? Math.max(pie.times.length, pieStepCount(pie.lines)) : 0;
  }

  @cached
  get piePopoverView() {
    const popover = this.piePopover;
    if (!popover) return null;
    const { slices, omitted } = pieSlicesAt(popover.lines, popover.timeIndex);
    return {
      x: popover.x,
      y: popover.y,
      slices,
      omitted,
      title: this.pieTimeLabel(popover.times, popover.timeIndex),
    };
  }

  // A click into the plot of a time-series chart shows the pie chart of that
  // time step next to it.
  private handleZoomedChartClick(
    chart: echarts.ECharts,
    event: { offsetX: number; offsetY: number },
  ) {
    if (performance.now() < this.suppressZoomClickUntil) return;
    if (
      chart !== this.zoomedChart ||
      this.zoomedPie ||
      this.piePopover ||
      this.activeTab !== TabName.TimeSeries
    ) {
      return;
    }
    const point = [event.offsetX, event.offsetY];
    let axisValue: number | undefined;
    try {
      if (!chart.containPixel({ gridIndex: 0 }, point)) return;
      const converted = chart.convertFromPixel({ gridIndex: 0 }, point) as
        | number[]
        | number;
      axisValue = Array.isArray(converted) ? converted[0] : converted;
    } catch {
      // A chart without a cartesian grid has no time steps to pick.
      return;
    }

    const option = chart.getOption() as {
      series?: unknown;
      xAxis?: { data?: unknown[] }[];
    };
    const times = (option.xAxis?.[0]?.data ?? []).map(Number);
    const lines = pieLinesFromOption(option, (seriesIndex) =>
      this.drawnSeriesColor(chart, seriesIndex),
    );
    const steps = Math.max(times.length, pieStepCount(lines));
    if (!lines.length || !steps || !Number.isFinite(axisValue)) return;

    const rect = chart.getDom().getBoundingClientRect();
    this.piePopover = {
      x: rect.left + event.offsetX,
      y: rect.top + event.offsetY,
      timeIndex: Math.min(Math.max(0, Math.round(axisValue!)), steps - 1),
      times,
      lines,
    };
  }

  // The color echarts drew a series in when the option doesn't name one (it
  // then comes from the theme palette). Not part of echarts' public API, so
  // it falls back to the palette order.
  private drawnSeriesColor(chart: echarts.ECharts, seriesIndex: number) {
    try {
      const style = (chart as unknown as EchartsInternals)
        .getModel()
        .getSeriesByIndex(seriesIndex)
        ?.getData()
        .getVisual('style');
      const color = style?.fill ?? style?.stroke;
      if (typeof color === 'string') return color;
    } catch {
      // Fall through to the palette.
    }
    return DEFAULT_CHART_COLOR_PALETTE[
      seriesIndex % DEFAULT_CHART_COLOR_PALETTE.length
    ];
  }

  @action openPieInZoom() {
    const popover = this.piePopover;
    this.piePopover = null;
    if (!popover) return;
    if (!pieSlicesAt(popover.lines, popover.timeIndex).slices.length) return;
    this.zoomedPie = {
      timeIndex: popover.timeIndex,
      times: popover.times,
      lines: popover.lines,
    };
    this.chartSaveMessage = null;
    void this.renderZoomedChart();
  }

  @action closePiePopover(event?: Event) {
    // The pointerdown that closes it must not let its click open the next.
    const target = event?.target;
    if (
      target instanceof globalThis.Node &&
      this.zoomedChartContainer?.contains(target)
    ) {
      this.suppressZoomClickUntil =
        performance.now() + PIE_CLOSE_CLICK_GRACE_MS;
    }
    this.piePopover = null;
  }

  @action stepZoomedPie(delta: number) {
    const pie = this.zoomedPieSource();
    if (!pie || !this.zoomedPie) return;
    const timeIndex = this.clampPieIndex(pie.lines, pie.times) + delta;
    if (timeIndex < 0 || timeIndex >= this.zoomedPieStepCount) return;
    this.zoomedPie = { ...this.zoomedPie, timeIndex };
    this.chartSaveMessage = null;
    void this.renderZoomedChart();
  }

  @action closeZoomedPie() {
    this.zoomedPie = null;
    this.chartSaveMessage = null;
    // The time-series chart it was opened from (or the editor selection).
    void this.renderZoomedChart();
  }

  get canStepZoomedPieBack() {
    const pie = this.zoomedPieSource();
    return !!pie && this.clampPieIndex(pie.lines, pie.times) > 0;
  }

  get canStepZoomedPieForward() {
    const pie = this.zoomedPieSource();
    return (
      !!pie &&
      this.clampPieIndex(pie.lines, pie.times) < this.zoomedPieStepCount - 1
    );
  }

  get isUpdatingSavedChart() {
    const saved = this.savedCharts.find(
      (chart) => chart.id === this.zoomedSavedChartId,
    );
    return !!saved && isSameName(saved.name, this.chartEditorChartName);
  }

  get canSaveZoomedChart() {
    return (
      this.canSaveChartSettings &&
      this.activeTab === TabName.TimeSeries &&
      !!this.chartEditorChartName.trim() &&
      !this.isSavingChart
    );
  }

  @action updateChartEditorChartName(event: Event) {
    this.chartEditorChartName = (event.target as HTMLInputElement).value;
    this.chartSaveMessage = null;
  }

  // Stores what the zoom shows - the editor's selection, its colors, the
  // chart type and the pie chart's time step - as a named chart of this model
  // version. Saving a saved chart under its own name updates it; saving
  // under another chart's name replaces that one.
  @action
  async saveZoomedChart(event?: Event) {
    event?.preventDefault();
    const name = this.chartEditorChartName.trim();
    if (!name || !this.canSaveZoomedChart || !this.zoomedChartContext) return;
    this.isSavingChart = true;
    this.chartSaveMessage = null;
    try {
      // Without the editor opened, its selection is what the chart shows.
      if (!this.isChartEditorPrepared) {
        this.isChartEditorPrepared = true;
        await this.prepareChartEditorResults(this.chartEditorLoadToken);
      }
      const config = this.currentChartConfig();
      if (!config) {
        this.chartSaveMessage = this.intl.t(
          'components.simulate_modal.chart_save_nothing',
        );
        return;
      }
      let targetId = this.isUpdatingSavedChart ? this.zoomedSavedChartId : null;
      if (!targetId) {
        const sameName = this.savedCharts.find((chart) =>
          isSameName(chart.name, name),
        );
        if (sameName) {
          if (
            !confirm(
              this.intl.t('components.simulate_modal.confirm_overwrite_chart', {
                name: sameName.name,
              }),
            )
          ) {
            return;
          }
          targetId = sameName.id;
        }
      }
      const saved = this.toSavedChart(
        await this.chartSettingsService.saveSimulationChart({
          modelsVersionsId: this.args.model.id!,
          ...(targetId ? { id: targetId } : {}),
          name,
          config,
        }),
      );
      this.savedCharts = byName([
        ...this.savedCharts.filter((chart) => chart.id !== saved.id),
        saved,
      ]);
      this.zoomedSavedChartId = saved.id;
      this.chartEditorChartName = saved.name;
      this.chartSaveMessage = this.intl.t(
        'components.simulate_modal.chart_saved',
      );
      void this.renderSavedChartCard(saved.id);
    } catch (error) {
      console.error('Failed to save the chart', error);
      this.chartSaveMessage = this.intl.t(
        'components.simulate_modal.chart_save_failed',
      );
    } finally {
      if (!this.isDestroying && !this.isDestroyed) this.isSavingChart = false;
    }
  }

  // The editor's selection as a saved chart's configuration; null when
  // nothing is selected.
  private currentChartConfig(): SavedChartConfig | null {
    const originId = this.chartEditorOriginId;
    const entries = this.chartEditorResults
      .filter(
        (result) =>
          result.isLoaded &&
          result.selectedSourceIds.length > 0 &&
          result.variables.some((variable) => variable.selected) &&
          // A live run that isn't stored can only stand for the shown result.
          (result.id === originId || result.id !== LIVE_CHART_EDITOR_RESULT_ID),
      )
      .map((result) => ({
        resultId: result.id === originId ? null : result.id,
        resultName: result.name.slice(0, 255),
        sourceIds: result.selectedSourceIds,
        variables: result.variables
          .filter((variable) => variable.selected)
          .map((variable) => ({
            name: variable.name,
            color: this.assignChartEditorColor(result.id, variable.name),
          })),
      }));
    if (!entries.length) return null;
    return {
      chartMode: this.chartMode === ChartMode.Bar ? 'bar' : 'line',
      tightYAxis: this.useStoredTightYAxis,
      ...(this.zoomedPie
        ? {
            pie: {
              timeIndex: (() => {
                const pie = this.zoomedPieSource()!;
                return this.clampPieIndex(pie.lines, pie.times);
              })(),
            },
          }
        : {}),
      entries,
    };
  }

  @action
  async deleteSavedChart(chart: SavedChart, event: Event) {
    event.stopPropagation();
    if (
      !confirm(
        this.intl.t('components.simulate_modal.confirm_delete_chart', {
          name: chart.name,
        }),
      )
    ) {
      return;
    }
    await this.chartSettingsService.deleteSimulationChart({
      id: chart.id,
    });
    this.savedCharts = this.savedCharts.filter(
      (candidate) => candidate.id !== chart.id,
    );
  }

  @action
  didInsertSavedChartCard(element: HTMLElement) {
    const id = element.dataset['savedChartId'];
    if (!id) return;
    this.savedCardCharts.get(id)?.dispose();
    this.savedCardCharts.set(id, echarts.init(element));
    void this.renderSavedChartCard(id);
  }

  @action
  willDestroySavedChartCard(element: HTMLElement) {
    const id = element.dataset['savedChartId'];
    if (!id) return;
    const chart = this.savedCardCharts.get(id);
    // A replacement card may already have registered a new chart with this ID.
    if (chart?.getDom() !== element) return;
    chart.dispose();
    this.savedCardCharts.delete(id);
  }

  private renderSavedChartCards() {
    for (const id of this.savedCardCharts.keys()) {
      void this.renderSavedChartCard(id);
    }
  }

  // Draws a saved chart for the stored result shown.
  private async renderSavedChartCard(id: string) {
    const chart = this.savedCardCharts.get(id);
    const saved = this.savedCharts.find((candidate) => candidate.id === id);
    const result = this.selectedStoredResult;
    const runs = this.storedBatchDatasets;
    if (!chart || !saved || !result || !runs.length) return;
    const option = await this.buildSavedChartOption(
      saved.config,
      runs,
      result.name,
    );
    // Something newer may have been drawn or shown meanwhile.
    if (
      chart.isDisposed() ||
      this.savedCardCharts.get(id) !== chart ||
      this.selectedStoredResult !== result ||
      this.storedBatchDatasets !== runs
    ) {
      return;
    }
    chart.setOption(option, { notMerge: true });
  }

  private async buildSavedChartOption(
    config: SavedChartConfig,
    originRuns: TimeSeriesDataset[],
    originName: string,
  ) {
    const entries = await this.savedChartEntries(
      config,
      originRuns,
      originName,
    );
    const option = buildChartEditorOption(entries, config.chartMode);
    if (!config.pie) {
      return {
        ...option,
        grid: { left: 48, right: 18, top: 42, bottom: 30 },
        yAxis: { scale: !!config.tightYAxis },
      };
    }
    const lines = pieLinesFromOption(option);
    const steps = Math.max(option.xAxis.data.length, pieStepCount(lines));
    const timeIndex = Math.min(config.pie.timeIndex, Math.max(0, steps - 1));
    return buildPieOption(pieSlicesAt(lines, timeIndex).slices, 'card');
  }

  // A saved chart's entries with the data they draw: the shown result for
  // its own share, the compared stored results for theirs. Variables and
  // sources a result doesn't have are left out.
  private async savedChartEntries(
    config: SavedChartConfig,
    originRuns: TimeSeriesDataset[],
    originName: string,
  ): Promise<ChartEntry[]> {
    const entries = await Promise.all(
      config.entries.map(async (entry): Promise<ChartEntry | null> => {
        const loaded =
          entry.resultId === null
            ? { name: originName, runs: originRuns }
            : await this.loadResultRuns(entry.resultId);
        const firstRun = loaded?.runs[0];
        if (!loaded || !firstRun) return null;
        const sources = this.getChartEditorSources(loaded.runs.length);
        const sourceIds = entry.sourceIds.filter((id) =>
          sources.some((source) => source.id === id),
        );
        const available = new Set(firstRun.series.map((series) => series.name));
        const variables = entry.variables
          .filter((variable) => available.has(variable.name))
          .map((variable, index) => ({
            name: variable.name,
            color:
              variable.color ??
              DEFAULT_CHART_COLOR_PALETTE[
                index % DEFAULT_CHART_COLOR_PALETTE.length
              ]!,
          }));
        return {
          label: loaded.name,
          runs: loaded.runs,
          sources,
          selectedSourceIds: sourceIds.length ? sourceIds : [sources[0]!.id],
          variables,
        };
      }),
    );
    return entries.filter((entry): entry is ChartEntry => entry !== null);
  }

  // The name and runs of a stored result, loaded once.
  private loadResultRuns(resultId: string) {
    let pending = this.resultRunsCache.get(resultId);
    if (!pending) {
      pending = (async () => {
        try {
          const result =
            this.storedResults.find((candidate) => candidate.id === resultId) ??
            (
              await this.chartSettingsService.findSimulationResults({
                modelsVersionsId: this.args.model.id!,
                id: resultId,
                $limit: 1,
              })
            ).data[0];
          if (!result) return null;
          return {
            name: result.name as string,
            runs: await this.getRunDatasets(result.result),
          };
        } catch (error) {
          console.error('Failed to load a compared result', error);
          this.resultRunsCache.delete(resultId);
          return null;
        }
      })();
      this.resultRunsCache.set(resultId, pending);
    }
    return pending;
  }

  @action
  savedChartTag(chart: SavedChart) {
    if (!chart.config.pie) return null;
    const times = this.storedBatchDatasets[0]?.times ?? [];
    const index = Math.min(
      chart.config.pie.timeIndex,
      Math.max(0, times.length - 1),
    );
    return this.intl.t('components.simulate_modal.pie_chart_at', {
      time: times.length
        ? this.intl.formatNumber(times[index]!, { maximumFractionDigits: 4 })
        : index + 1,
    });
  }

  @action
  async downloadSavedChartCardPng(chartId: string, name: string) {
    const chart = this.savedCardCharts.get(chartId);
    await this.downloadChartAsPng(chart, !chart, name);
  }

  // The stored result charts read useStoredTightYAxis in their own options;
  // the zoomed time-series chart builds its options elsewhere, so the same
  // setting is applied on top here.
  private withTightYAxisRange<T extends { yAxis?: object }>(option: T): T {
    return {
      ...option,
      yAxis: { ...option.yAxis, scale: this.useStoredTightYAxis },
    };
  }

  @action async toggleZoomedYAxisRange(event: Event) {
    this.toggleStoredYAxisRange(event);
    await this.renderZoomedChart();
  }

  // Lists every stored result of this version, but loads only the data the
  // zoomed chart already shows (its own result or the live run). The other
  // results come as names and run counts; their data is loaded when they are
  // expanded (loadChartEditorResult), as a version can hold many results of
  // several MB each. With a saved chart's configuration (`preset`), its
  // selection, data sources and colors are preselected instead, and the
  // results it compares are loaded too.
  private async prepareChartEditorResults(
    loadToken: number,
    preset?: SavedChartConfig,
  ) {
    const isStale = () =>
      loadToken !== this.chartEditorLoadToken ||
      this.isDestroying ||
      this.isDestroyed;
    this.isChartEditorLoading = true;
    try {
      const summaries = await this.findChartEditorResultSummaries(isStale);
      if (isStale()) return;

      const origin =
        this.zoomedChartContext === 'stored' ? this.selectedStoredResult : null;
      const runsByResult = new Map<string, TimeSeriesDataset[]>();
      if (origin) {
        // The open result's runs are already prepared for its charts.
        const originRuns = this.storedBatchDatasets.length
          ? this.storedBatchDatasets
          : await this.getRunDatasets(origin.result);
        if (isStale()) return;
        runsByResult.set(origin.id, originRuns);
      }

      // A saved chart's entries by the editor entry they select in.
      const presetSelections = new Map<
        string,
        SavedChartConfig['entries'][number]
      >();
      if (preset) {
        const presetOriginId = this.chartEditorOriginId;
        for (const entry of preset.entries) {
          const id = entry.resultId ?? presetOriginId;
          if (id && !presetSelections.has(id)) presetSelections.set(id, entry);
        }
        await Promise.all(
          preset.entries.map(async ({ resultId }) => {
            if (!resultId) return;
            const loaded = await this.loadResultRuns(resultId);
            if (loaded) runsByResult.set(resultId, loaded.runs);
          }),
        );
        if (isStale()) return;
      }

      // Preselect exactly what the zoomed chart shows. The "all outputs" card
      // holds every series but only draws the outputs switched on in the
      // extended options, so its selection comes from that list instead.
      const isOverviewCard = this.zoomedStoredCardId === 'all';
      const sourceSeries = this.zoomedStoredCardId
        ? (this.storedChartCards.find(
            (card) => card.id === this.zoomedStoredCardId,
          )?.dataset.series ?? [])
        : this.zoomedChartContext === 'stored'
          ? ((this.storedCurrentDataset as TimeSeriesDataset | null)?.series ??
            [])
          : ((this.currentDataset as TimeSeriesDataset | null)?.series ?? []);
      const selectedNames = new Set(
        isOverviewCard
          ? this.enabledOverviewOutputs
          : sourceSeries.map((series) => series.name),
      );

      // Likewise keep the overview's custom output colors, so the chart
      // doesn't change colors the moment the selection is edited.
      const originRuns = origin ? runsByResult.get(origin.id) : undefined;
      if (isOverviewCard && origin && originRuns) {
        const colors = new Map(
          this.overviewOutputOptions.map((output) => [
            output.name,
            output.color,
          ]),
        );
        runsByResult.set(
          origin.id,
          originRuns.map((run) => ({
            ...run,
            series: run.series.map((series) => ({
              ...series,
              color: colors.get(series.name) ?? series.color,
            })),
          })),
        );
      }

      const entries: ChartEditorResultSummary[] = [...summaries];
      if (origin && !entries.some((entry) => entry.id === origin.id)) {
        entries.unshift({
          id: origin.id,
          name: origin.name,
          runCount: runsByResult.get(origin.id)!.length,
        });
      }
      // A live chart isn't a stored result, so list it as its own entry -
      // otherwise the first checkbox click would replace the chart the user
      // opened with a single unrelated variable.
      const liveDataset = this.currentDataset as TimeSeriesDataset | null;
      if (this.zoomedChartContext === 'live' && liveDataset) {
        const liveRuns =
          this.batchTimeSeriesDatasets.length > 1
            ? this.batchTimeSeriesDatasets
            : [liveDataset];
        runsByResult.set(LIVE_CHART_EDITOR_RESULT_ID, liveRuns);
        entries.unshift({
          id: LIVE_CHART_EDITOR_RESULT_ID,
          name: this.intl.t('components.simulate_modal.current_simulation'),
          runCount: liveRuns.length,
        });
      }
      const originId = this.chartEditorOriginId;

      this.chartEditorRuns = runsByResult;
      this.chartEditorResults = entries.map((entry) => {
        const runs = runsByResult.get(entry.id);
        const sources = this.getChartEditorSources(
          runs?.length ?? entry.runCount,
        );
        if (preset) {
          const selection = presetSelections.get(entry.id);
          const names = new Set(
            selection?.variables.map((variable) => variable.name),
          );
          const sourceIds = (selection?.sourceIds ?? []).filter((id) =>
            sources.some((source) => source.id === id),
          );
          return {
            id: entry.id,
            name: entry.name,
            sources,
            selectedSourceIds: sourceIds.length ? sourceIds : [sources[0]!.id],
            variables: (runs?.[0]?.series ?? []).map((series) => ({
              name: series.name,
              selected: names.has(series.name),
            })),
            isLoaded: !!runs,
          };
        }
        return {
          id: entry.id,
          name: entry.name,
          sources,
          selectedSourceIds:
            entry.id === originId
              ? this.getOriginChartEditorSourceIds(
                  runs?.length ?? entry.runCount,
                )
              : [sources[0]!.id],
          variables: (runs?.[0]?.series ?? []).map((series) => ({
            name: series.name,
            selected: entry.id === originId && selectedNames.has(series.name),
          })),
          isLoaded: !!runs,
        };
      });
      if (preset) {
        // A saved chart keeps the colors it was saved with.
        for (const [resultId, selection] of presetSelections) {
          const series = runsByResult.get(resultId)?.[0]?.series ?? [];
          for (const variable of selection.variables) {
            if (!series.some((candidate) => candidate.name === variable.name)) {
              continue;
            }
            if (variable.color) {
              this.chartEditorColors.set(
                this.chartEditorColorKey(resultId, variable.name),
                variable.color,
              );
            } else {
              this.assignChartEditorColor(resultId, variable.name);
            }
          }
        }
        return;
      }
      // The preselected variables count as added first, keeping the colors
      // the zoomed chart already shows them in.
      const originSeries = originId
        ? (runsByResult.get(originId)?.[0]?.series ?? [])
        : [];
      for (const series of originSeries) {
        if (selectedNames.has(series.name)) {
          this.assignChartEditorColor(originId!, series.name, series.color);
        }
      }
    } catch (error) {
      console.error('Failed to load results for the chart editor', error);
    } finally {
      if (loadToken === this.chartEditorLoadToken) {
        this.isChartEditorLoading = false;
      }
    }
  }

  // Names and run counts of every stored result of this version, without
  // their data, in pages the backend accepts.
  private async findChartEditorResultSummaries(isStale: () => boolean) {
    const summaries: ChartEditorResultSummary[] = [];
    for (;;) {
      const page = await (
        this.feathers.app.service('models') as any
      ).findSimulationResults({
        modelsVersionsId: this.args.model.id!,
        summary: true,
        $skip: summaries.length,
        $limit: CHART_EDITOR_RESULTS_PAGE_SIZE,
      });
      if (isStale()) return summaries;
      summaries.push(...page.data);
      if (!page.data.length || summaries.length >= page.total) {
        return summaries;
      }
    }
  }

  // Loads the data of a result once it is expanded in the editor.
  @action async loadChartEditorResult(resultId: string) {
    const entry = this.chartEditorResults.find(
      (candidate) => candidate.id === resultId,
    );
    if (!entry || entry.isLoaded || entry.isLoading) return;
    const loadToken = this.chartEditorLoadToken;
    const isStale = () =>
      loadToken !== this.chartEditorLoadToken ||
      this.isDestroying ||
      this.isDestroyed;
    this.updateChartEditorResult(resultId, {
      isLoading: true,
      loadFailed: false,
    });
    try {
      // The current page of the results list already holds the data.
      const result =
        this.storedResults.find((candidate) => candidate.id === resultId) ??
        (
          await (
            this.feathers.app.service('models') as any
          ).findSimulationResults({
            modelsVersionsId: this.args.model.id!,
            id: resultId,
            $limit: 1,
          })
        ).data[0];
      if (isStale()) return;
      if (!result) throw new Error(`Simulation result ${resultId} not found`);
      const runs = await this.getRunDatasets(result.result);
      if (isStale()) return;

      this.chartEditorRuns.set(resultId, runs);
      const sources = this.getChartEditorSources(runs.length);
      const sourceIds = new Set(sources.map((source) => source.id));
      const current = this.chartEditorResults.find(
        (candidate) => candidate.id === resultId,
      );
      const selectedSourceIds = (current?.selectedSourceIds ?? []).filter(
        (id) => sourceIds.has(id),
      );
      this.updateChartEditorResult(resultId, {
        sources,
        selectedSourceIds: selectedSourceIds.length
          ? selectedSourceIds
          : [sources[0]!.id],
        variables: (runs[0]?.series ?? []).map((series) => ({
          name: series.name,
          selected: false,
        })),
        isLoaded: true,
        isLoading: false,
      });
    } catch (error) {
      console.error('Failed to load a result for the chart editor', error);
      if (!isStale()) {
        this.updateChartEditorResult(resultId, {
          isLoading: false,
          loadFailed: true,
        });
      }
    }
  }

  private updateChartEditorResult(
    resultId: string,
    changes: Partial<ChartEditorResult>,
  ) {
    this.chartEditorResults = this.chartEditorResults.map((result) =>
      result.id === resultId ? { ...result, ...changes } : result,
    );
  }

  // Every run of a stored result as a time series; a result without a batch
  // is its own single run.
  private getRunDatasets(result: StoredSimulationResult['result']) {
    const runs = result.batchResults?.length ? result.batchResults : [result];
    return Promise.all(runs.map((run) => this.getTimeSeriesDataset(run)));
  }

  // A batch offers its median, the spread band and each single run; a plain
  // result only has its one run, so there's nothing to choose.
  private getChartEditorSources(runCount: number): ChartEditorSource[] {
    if (runCount <= 1) {
      return [
        {
          id: 'run-0',
          label: this.intl.t('components.simulate_modal.simulation_run', {
            number: 1,
          }),
        },
      ];
    }
    return [
      { id: 'median', label: this.intl.t('components.simulate_modal.median') },
      { id: 'tunnel', label: this.intl.t('components.simulate_modal.tunnel') },
      ...Array.from({ length: runCount }, (_, runIndex) => ({
        id: `run-${runIndex}`,
        label: this.intl.t('components.simulate_modal.simulation_run', {
          number: runIndex + 1,
        }),
      })),
    ];
  }

  // The sources the zoomed chart itself currently draws for the result it
  // was opened from.
  private getOriginChartEditorSourceIds(runCount: number): string[] {
    if (runCount <= 1) return ['run-0'];
    if (this.zoomedChartContext === 'live') {
      return [
        'median',
        ...(this.chartMode === ChartMode.Line ? ['tunnel'] : []),
        ...(this.selectedBatchRun >= 0 ? [`run-${this.selectedBatchRun}`] : []),
      ];
    }
    // The overview card draws only the active run of every enabled output.
    if (this.zoomedStoredCardId === 'all') {
      return [`run-${this.activeStoredRun}`];
    }
    if (!this.zoomedStoredCardId) return ['median'];
    return [
      ...(this.showStoredMedian ? ['median'] : []),
      ...(this.showStoredTunnel ? ['tunnel'] : []),
      ...[...this.selectedStoredBatchRuns]
        .sort((a, b) => a - b)
        .map((runIndex) => `run-${runIndex}`),
    ];
  }

  private chartEditorColorKey(resultId: string, variableName: string) {
    return `${resultId}\u0000${variableName}`;
  }

  // A variable keeps the color it got when it was added for as long as it
  // stays selected, so adding or removing others never recolors the lines
  // already on the chart. It gets its own chart color when that is still
  // free (the same variable from two results would otherwise look alike),
  // else the first palette color nobody uses yet.
  private assignChartEditorColor(
    resultId: string,
    variableName: string,
    preferredColor?: string,
  ) {
    const key = this.chartEditorColorKey(resultId, variableName);
    const assigned = this.chartEditorColors.get(key);
    if (assigned) return assigned;
    const used = new Set(this.chartEditorColors.values());
    const color =
      preferredColor && !used.has(preferredColor)
        ? preferredColor
        : (DEFAULT_CHART_COLOR_PALETTE.find(
            (candidate) => !used.has(candidate),
          ) ??
          DEFAULT_CHART_COLOR_PALETTE[
            used.size % DEFAULT_CHART_COLOR_PALETTE.length
          ]!);
    this.chartEditorColors.set(key, color);
    return color;
  }

  // Builds the zoomed chart from the editor selection: for every selected
  // variable one line per chosen median/run and a band for the spread.
  private getChartEditorOption() {
    const entries: ChartEntry[] = this.chartEditorResults.flatMap((result) => {
      const runs = this.chartEditorRuns.get(result.id) ?? [];
      const firstRun = runs[0];
      if (!firstRun || !result.selectedSourceIds.length) return [];
      const variables = result.variables.flatMap((variable) => {
        if (!variable.selected) return [];
        const baseSeries = firstRun.series.find(
          (series) => series.name === variable.name,
        );
        if (!baseSeries) return [];
        // Median, runs and spread of one variable share its color.
        const color = this.assignChartEditorColor(
          result.id,
          variable.name,
          baseSeries.color,
        );
        return [{ name: variable.name, color }];
      });
      return variables.length
        ? [
            {
              label: result.name,
              runs,
              sources: result.sources,
              selectedSourceIds: result.selectedSourceIds,
              variables,
            },
          ]
        : [];
    });
    return buildChartEditorOption(
      entries,
      this.chartMode === ChartMode.Bar ? 'bar' : 'line',
    );
  }

  get isZoomedChartDownloadDisabled() {
    return !this.zoomedChart;
  }

  @action
  async downloadZoomedChartPng() {
    await this.downloadChartAsPng(
      this.zoomedChart,
      this.isZoomedChartDownloadDisabled,
    );
  }

  // Series names for the currently displayed stored time-series chart, used
  // to list one color picker row per dataset in the colors menu.
  get storedSeriesNames(): string[] {
    if (this.activeTab !== TabName.TimeSeries) return [];
    const dataset = this.storedCurrentDataset as TimeSeriesDataset | null;
    return dataset?.series.map((series) => series.name) ?? [];
  }

  get hasStoredColorOverrides(): boolean {
    return Object.keys(this.storedSeriesColorOverrides).length > 0;
  }

  @action
  getStoredSeriesColor(seriesName: string): string {
    if (this.storedSeriesColorOverrides[seriesName]) {
      return this.storedSeriesColorOverrides[seriesName];
    }
    const dataset = this.storedCurrentDataset as TimeSeriesDataset | null;
    // Every series gets a resolved color from withResolvedSeriesColors() when
    // the dataset is built, so this default only matters before that's run.
    return (
      dataset?.series.find((series) => series.name === seriesName)?.color ??
      DEFAULT_CHART_COLOR_PALETTE[0]!
    );
  }

  // Fills in the exact color each series will actually render with - either
  // its own persisted chartColor, or the same default palette color echarts
  // would auto-assign it - so the color picker's initial swatch always
  // matches what's currently in the chart instead of a guessed fallback.
  private withResolvedSeriesColors(
    dataset: TimeSeriesDataset,
  ): TimeSeriesDataset {
    return {
      ...dataset,
      series: dataset.series.map((series, index) => ({
        ...series,
        color:
          series.color ??
          DEFAULT_CHART_COLOR_PALETTE[
            index % DEFAULT_CHART_COLOR_PALETTE.length
          ],
      })),
    };
  }

  @action
  setStoredSeriesColor(seriesName: string, event: Event) {
    const color = (event.target as HTMLInputElement).value;
    this.storedSeriesColorOverrides = {
      ...this.storedSeriesColorOverrides,
      [seriesName]: color,
    };
    this.refreshStoredChartColors();
  }

  @action
  resetStoredSeriesColors() {
    this.storedSeriesColorOverrides = {};
    this.refreshStoredChartColors();
  }

  // Re-applies color overrides to the already-built dataset without
  // rebuilding it (no node lookups, no loading spinner) - just a cheap
  // setOption() on whichever chart instances are currently showing it.
  private refreshStoredChartColors() {
    const dataset = this.storedCurrentDataset;
    if (!dataset) return;
    const index = this.chartStepIndex(dataset, 'stored');

    if (this.storedChart) {
      this.storedChart.setOption(
        this.tabNameToChartOptionByIndex[this.activeTab](
          index,
          dataset,
          this.storedSeriesColorOverrides,
        ),
      );
    }
    if (this.zoomedChart && this.zoomedChartContext === 'stored') {
      this.zoomedChart.setOption(
        this.tabNameToChartOptionByIndex[this.activeTab](
          index,
          dataset,
          this.storedSeriesColorOverrides,
        ),
      );
    }
  }

  @action
  async renameStoredResult(result: StoredSimulationResult, event: Event) {
    const name = (event.target as HTMLInputElement).value.trim();
    if (!name) return;
    result.name = name;
    this.resultRunsCache.delete(result.id);
    await (this.feathers.app.service('models') as any).renameSimulationResult({
      id: result.id,
      name,
    });
    this.storedResults = [...this.storedResults];
  }

  @action
  async deleteStoredResult(result: StoredSimulationResult, event: Event) {
    // Stop the click from also bubbling up to the item's own "select" handler.
    event.stopPropagation();

    const confirmed = confirm(
      this.intl.t('components.simulate_modal.confirm_delete_result'),
    );
    if (!confirmed) return;

    await (this.feathers.app.service('models') as any).deleteSimulationResult({
      id: result.id,
    });
    this.resultRunsCache.delete(result.id);

    if (this.selectedStoredResult?.id === result.id) {
      this.selectedStoredResult = null;
      this.showStoredScatterPlotTab = false;
      this.disposeStoredCharts();
      this.storedChart = undefined;
      this.storedCurrentDataset = null;
      this.storedChartCards = [];
      this.storedBatchDatasets = [];
    }

    if (this.storedResults.length === 1 && this.resultsPage > 1) {
      this.resultsPage -= 1;
    }
    await this.loadStoredResults(!this.selectedStoredResult);
  }

  @action
  async changeResultsPage(page: number) {
    if (page < 1 || page > this.resultsPages) return;
    this.resultsPage = page;
    await this.loadStoredResults();
  }

  @action
  async getTimeSeriesDataset(simulateResult: SimulationResult) {
    const data = simulateResult;

    const series: ChartSeries[] = [];

    for (const [nodeId, value] of Object.entries(data.nodes)) {
      const node = await this.store.findRecord<Node>('node', nodeId);
      const chartColor = (node.data as { chartColor?: string }).chartColor;

      if (
        node.type !== NodeType.Flow &&
        node.type !== NodeType.OgcApiFeatures &&
        node.type !== NodeType.Population
      ) {
        if (this.isNumberArray(value.series)) {
          series.push({
            type: 'line',
            name: node.name,
            data: value.series,
            color: chartColor,
          });
        } else if (this.isNumberArrayArray(value.series)) {
          const subSeries = value.series.reduce((acc, current, timeIndex) => {
            current.forEach((innerValue, subSeriesNumber) => {
              if (!acc[subSeriesNumber]) {
                acc[subSeriesNumber] = {
                  type: 'line',
                  name: `${node.name} - ${subSeriesNumber}`,
                  data: [],
                  color: chartColor,
                };
              }
              acc[subSeriesNumber].data[timeIndex] = innerValue;
            });
            return acc;
          }, [] as ChartSeries[]);

          series.push(...subSeries);
        } else if (this.isObjectNumberArray(value.series)) {
          const subSeries = value.series.reduce(
            (acc, current, timeIndex) => {
              for (const [key, innerValue] of Object.entries(current)) {
                if (!acc.has(key)) {
                  acc.set(key, {
                    type: 'line',
                    name: `${node.name} - ${key}`,
                    data: [],
                    color: chartColor,
                  });
                }
                acc.get(key)!.data[timeIndex] = innerValue;
              }
              return acc;
            },
            new Map() as Map<string, ChartSeries>,
          );

          series.push(...Array.from(subSeries.values()));
        }
      }
    }

    return { series, times: simulateResult.times };
  }

  private quantile(values: number[], percentile: number) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const position = (sorted.length - 1) * percentile;
    const lowerIndex = Math.floor(position);
    const fraction = position - lowerIndex;
    const lower = sorted[lowerIndex]!;
    const upper = sorted[lowerIndex + 1] ?? lower;
    return lower + (upper - lower) * fraction;
  }

  private getBatchSeriesValues(
    seriesName: string,
    timeIndex: number,
    datasets = this.batchTimeSeriesDatasets,
  ) {
    return datasets
      .map(
        (dataset) =>
          dataset.series.find((series) => series.name === seriesName)?.data[
            timeIndex
          ],
      )
      .filter((value): value is number => typeof value === 'number');
  }

  private createBatchMedianDataset(
    datasets = this.batchTimeSeriesDatasets,
  ): TimeSeriesDataset {
    const firstDataset = datasets[0]!;
    return {
      times: firstDataset.times,
      series: firstDataset.series.map((series) => ({
        ...series,
        data: series.data.map((_, timeIndex) =>
          this.quantile(
            this.getBatchSeriesValues(series.name, timeIndex, datasets),
            0.5,
          ),
        ),
      })),
    };
  }

  @action
  async selectBatchRun(event: Event) {
    this.selectedBatchRun = Number.parseInt(
      (event.target as HTMLSelectElement).value,
      10,
    );
    this.simulationResult =
      this.selectedBatchRun >= 0
        ? this.batchResults[this.selectedBatchRun]
        : this.batchResults[0];
    this.currentDataset = this.createBatchMedianDataset();
    await this.updateDatasetFromAnimationCursor();
    if (this.isChartZoomOpen && this.zoomedChartContext === 'live') {
      await this.renderZoomedChart();
    }
  }

  @action
  async getScatterPlotDataset(simulateResult: SimulationResult) {
    const series: ScatterDataset[][] = [];
    let hasPointOutputs = false;
    // Agents that can be tracked, per population, sized by the most points
    // any of its outputs had in one step.
    const agentGroups = new Map<string, AgentGroup>();
    const addAgentGroup = (population: Node, count: number) => {
      const existing = agentGroups.get(population.id!);
      if (existing && existing.agents.length >= count) return;
      agentGroups.set(
        population.id!,
        agentGroup(
          population.id!,
          population.name,
          count,
          agentNamesOf(population.data),
        ),
      );
    };

    for (const [nodeId, value] of Object.entries(simulateResult.nodes)) {
      const populationNode = await this.store.findRecord<Node>('node', nodeId);

      // Any other output whose value is a list of [x, y] pairs (e.g. OGC
      // coordinates) becomes one point series per node and time step.
      if (populationNode.type !== NodeType.Population) {
        const chartColor = (populationNode.data as { chartColor?: string })
          .chartColor;
        const steps = (value.series as unknown[]).map((step) => ({
          step,
          data: toPointData(step),
        }));
        // Points of e.g. `[Population].FindAll().Map(x.Location())` are that
        // population's agents in index order - provided the output is linked
        // from exactly one population and lists the same number of points in
        // every step (a filtering formula would shift the order).
        const population = await this.linkedPopulationOf(populationNode);
        const counts = new Set(
          steps.map(({ step, data }) =>
            Array.isArray(step) && data ? data.length : -1,
          ),
        );
        const agentCount = counts.size === 1 ? [...counts][0]! : -1;
        const names =
          population && agentCount > 0 ? agentNamesOf(population.data) : null;
        if (population && names) addAgentGroup(population, agentCount);

        steps.forEach(({ data: points }, timeIndex) => {
          if (!points) return;
          hasPointOutputs = true;
          const data =
            population && names
              ? withAgentIdentity(points, population.id!, names)
              : points;
          const dataset = {
            type: 'scatter',
            name: populationNode.name,
            label: populationNode.name,
            data,
            ...(chartColor ? { itemStyle: { color: chartColor } } : {}),
          };
          if (series[timeIndex]) {
            series[timeIndex]!.push(dataset);
          } else {
            series[timeIndex] = [dataset];
          }
        });
        continue;
      }

      const [edge] = (await populationNode.targetEdgesWithGhosts).filter(
        (edge) => edge.type === EdgeType.AgentPopulation,
      );

      const allStates = await this.store.query<Node>('node', {
        parentId: edge?.source?.id ?? null,
        type: NodeType.State,
      });

      if (populationNode?.type === NodeType.Population) {
        const names = agentNamesOf(populationNode.data);
        let timeIndex = 0;
        for (const current of value.series) {
          const datasets = [];
          if (Array.isArray(current)) {
            const populationData: ScatterPoint[] = [];
            const stateLocationsMap = new Map<Node, ScatterPoint[]>(
              allStates.map((s) => [s, []]),
            );
            addAgentGroup(populationNode, current.length);

            // Agents come in index order, so the n-th entry is agent n.
            current.forEach((stateLocation: unknown, agentIndex: number) => {
              if (
                typeof stateLocation !== 'object' ||
                stateLocation === null ||
                !('location' in stateLocation) ||
                !('state' in stateLocation)
              ) {
                return;
              }
              const { location: value, state } = stateLocation as {
                location: [number, number] | null;
                state: unknown[] | null;
              };
              const location: ScatterPoint = {
                id: names[agentIndex] || String(agentIndex + 1),
                value,
                agent: agentKey(populationNode.id!, agentIndex + 1),
              };

              populationData.push(location);
              // The adapter lists the node ids of the agent's active states.
              const activeStates = new Set((state ?? []).map(String));
              for (const stateNode of allStates) {
                stateLocationsMap
                  .get(stateNode)!
                  .push(
                    activeStates.has(String(stateNode.id))
                      ? location
                      : { ...location, value: null },
                  );
              }
            });

            datasets.push({
              type: 'scatter',
              name: populationNode.name,
              label: populationNode.name,
              data: populationData,
            });
            for (const [stateNodes, locations] of stateLocationsMap.entries()) {
              datasets.push({
                type: 'scatter',
                name: stateNodes.name,
                label: stateNodes.name,
                data: locations,
              });
            }
          }

          if (series[timeIndex]) {
            series[timeIndex]!.push(...datasets);
          } else {
            series[timeIndex] = datasets;
          }
          timeIndex++;
        }
      }
    }

    return {
      times: simulateResult.times,
      series,
      hasPointOutputs,
      agentGroups: [...agentGroups.values()],
    };
  }

  // The one population linked into `node` (through ghosts too), whose agents
  // its points may describe; null for none or several.
  private async linkedPopulationOf(node: Node): Promise<Node | null> {
    const populations = new Map<string, Node>();
    for (const edge of await node.targetEdgesWithGhosts) {
      if (edge.type !== EdgeType.Link) continue;
      let source = await edge.source;
      if (source?.isGhost) source = await source.ghostParent;
      if (source?.type === NodeType.Population) {
        populations.set(source.id!, source);
      }
    }
    return populations.size === 1 ? [...populations.values()][0]! : null;
  }

  @action
  private async updateDatasetFromAnimationCursor() {
    if (!this.currentDataset) {
      return;
    }
    const index = this.getDatasetIndex(this.currentDataset!.times);
    if (
      this.activeTab === TabName.ScatterPlot &&
      this.scatterStepIndex !== index
    ) {
      this.scatterStepIndex = index;
    }

    // No chart element while the panel is closed; the step index above still
    // drives the map and slider once it reopens.
    const chart = this.ensureLiveChart();
    if (!chart) return;
    const optionsByIndex =
      this.tabNameToChartOptionByIndex[this.activeTab](index);

    chart.setOption(optionsByIndex, { replaceMerge: ['series'] });
  }

  @action
  private getTimeseriesChartOptionByIndex(
    index: number,
    sourceDataset: TimeSeriesDataset | ScatterPlotDataset | null = this
      .currentDataset,
    colorOverrides?: Record<string, string>,
  ) {
    const timeSeriesDataset = sourceDataset as TimeSeriesDataset;
    const shouldStackBars =
      this.chartMode === ChartMode.Bar && timeSeriesDataset.series.length > 1;

    const slicedSeries = timeSeriesDataset.series.map((d) => ({
      ...d,
      data: d.data.slice(0, index + 1),
    }));

    // In bar mode, series represent ascending value bands (e.g. nested
    // stocks) rather than parts to sum, so instead of stacking the raw
    // values (which echarts would add up as a+b+c), we stack the deltas
    // between consecutive series - that renders each band from the
    // previous series' value up to its own, while the tooltip still shows
    // the original raw value via `rawValue`.
    const dataset = slicedSeries.map((d, seriesIndex) => {
      const color = colorOverrides?.[d.name] ?? d.color;
      const previousSeries = slicedSeries[seriesIndex - 1];
      const data = shouldStackBars
        ? d.data.map((value, i) => ({
            value: value - (previousSeries?.data[i] ?? 0),
            rawValue: value,
          }))
        : d.data;

      return {
        ...d,
        type: this.chartMode,
        stack: shouldStackBars ? 'simulation-values' : undefined,
        ...(color
          ? {
              itemStyle: { color },
              lineStyle: { color },
            }
          : {}),
        data,
      };
    });

    const showsBatchTunnel =
      this.chartMode === ChartMode.Line &&
      sourceDataset === this.currentDataset &&
      this.batchTimeSeriesDatasets.length > 1;
    const tunnelSeries = showsBatchTunnel
      ? slicedSeries.flatMap((series, seriesIndex) => {
          const lower = series.data.map((_, timeIndex) =>
            this.quantile(
              this.getBatchSeriesValues(series.name, timeIndex),
              0.1,
            ),
          );
          const upper = series.data.map((_, timeIndex) =>
            this.quantile(
              this.getBatchSeriesValues(series.name, timeIndex),
              0.9,
            ),
          );
          const color =
            colorOverrides?.[series.name] ??
            series.color ??
            DEFAULT_CHART_COLOR_PALETTE[
              seriesIndex % DEFAULT_CHART_COLOR_PALETTE.length
            ];
          const stack = `simulation-tunnel-${seriesIndex}`;
          const selectedSeries =
            this.selectedBatchRun >= 0
              ? this.batchTimeSeriesDatasets[
                  this.selectedBatchRun
                ]?.series.find((candidate) => candidate.name === series.name)
              : undefined;

          return [
            {
              name: `${series.name}-tunnel-base`,
              type: 'line',
              stack,
              stackStrategy: 'all',
              data: lower,
              symbol: 'none',
              lineStyle: { opacity: 0 },
              areaStyle: { opacity: 0 },
              tooltip: { show: false },
              silent: true,
            },
            {
              name: `${series.name}-tunnel-range`,
              type: 'line',
              stack,
              stackStrategy: 'all',
              data: upper.map((value, timeIndex) => value - lower[timeIndex]!),
              symbol: 'none',
              lineStyle: { opacity: 0 },
              areaStyle: { color, opacity: 0.18 },
              tooltip: { show: false },
              silent: true,
            },
            ...(selectedSeries
              ? [
                  {
                    name: `${series.name} – Simulation ${this.selectedBatchRun + 1}`,
                    type: 'line',
                    data: selectedSeries.data.slice(0, index + 1),
                    symbol: 'none',
                    lineStyle: { color, width: 3 },
                    itemStyle: { color },
                  },
                ]
              : []),
          ];
        })
      : [];

    return {
      legend: {
        type: 'scroll',
        data: dataset.map((d) => d.name),
        top: 10,
      },
      xAxis: {
        data: timeSeriesDataset.times,
      },
      yAxis: {},
      tooltip: {
        trigger: 'axis',
        ...(shouldStackBars
          ? {
              formatter: (params: any) => {
                const items = Array.isArray(params) ? params : [params];
                if (!items.length) return '';
                const rows = items
                  .map((item) => {
                    const rawValue = item.data?.rawValue ?? item.value;
                    return `${item.marker}${item.seriesName}: ${rawValue}`;
                  })
                  .join('<br/>');
                return `${items[0].axisValueLabel ?? items[0].name}<br/>${rows}`;
              },
            }
          : {}),
      },
      animation: false,
      series: [...tunnelSeries, ...dataset],
    };
  }

  @action
  private getScatterPlotChartOptionByIndex(
    index: number,
    sourceDataset: TimeSeriesDataset | ScatterPlotDataset | null = this
      .currentDataset,
  ) {
    const scatterDataset = sourceDataset as ScatterPlotDataset;
    const view = this.scatterViewOf(scatterDataset, index);
    // Geographic points (e.g. longitude 10, latitude 53) would be squeezed
    // into a corner if the axes started at zero.
    const axis = {
      type: 'value',
      ...(scatterDataset.hasPointOutputs ? { scale: true } : {}),
    };
    // Tracked agents: their trail up to this step, then their position,
    // labelled and outlined above all other points.
    const agentSeries = view.agents.flatMap((agent) => [
      ...(agent.trail.length > 1
        ? [
            {
              type: 'line',
              name: agent.label,
              data: agent.trail,
              showSymbol: false,
              lineStyle: { color: agent.color, width: 2, opacity: 0.8 },
              itemStyle: { color: agent.color },
              silent: true,
              tooltip: { show: false },
              z: 3,
            },
          ]
        : []),
      ...(agent.position
        ? [
            {
              type: 'scatter',
              name: agent.label,
              data: [
                {
                  id: agent.label,
                  count: 1,
                  value: agent.position,
                  seriesName: agent.seriesName,
                },
              ],
              symbolSize: 14,
              itemStyle: {
                color: agent.color,
                borderColor: '#000',
                borderWidth: 2,
              },
              label: {
                show: true,
                formatter: agent.label,
                position: 'top',
                fontWeight: 'bold',
              },
              z: 4,
            },
          ]
        : []),
    ]);
    // Points sharing a position become one symbol, sized and labelled by
    // their count, so the distribution stays visible. While agents are
    // tracked, the others fade into the background.
    const series = view.series.map((dataset) => ({
      ...dataset,
      itemStyle: { ...dataset.itemStyle, opacity: view.faded ? 0.3 : 1 },
      data: groupScatterPoints(dataset.data).map(({ ids, value }) => ({
        id:
          ids.length > 8 ? `${ids.slice(0, 8).join(', ')}, …` : ids.join(', '),
        count: ids.length,
        value,
        symbolSize: Math.min(48, 10 * Math.sqrt(ids.length)),
        label: {
          show: ids.length > 1,
          formatter: String(ids.length),
          position: 'inside',
          fontSize: 10,
        },
      })),
    }));
    return {
      legend: {
        type: 'scroll',
        data: [
          ...view.series.map((d) => d.name),
          ...view.agents.map((agent) => agent.label),
        ],
        top: 10,
      },
      xAxis: axis,
      yAxis: axis,
      tooltip: {
        trigger: 'item',
        formatter: (params: {
          seriesName: string;
          data: {
            id: string;
            count: number;
            value: [number, number];
            seriesName?: string;
          };
        }) => {
          const { id, count, value } = params.data;
          // A tracked agent is named after itself; its output comes first.
          const seriesName = params.data.seriesName ?? params.seriesName;
          const title =
            count > 1
              ? `${seriesName}: ${this.intl.t(
                  'components.simulate_modal.points_count',
                  { count },
                )} (${id})`
              : `${seriesName} ${id}`;
          return `${echarts.format.encodeHTML(title)}<br/>x: ${value[0]}, y: ${value[1]}`;
        },
      },
      animation: false,
      series: [...series, ...agentSeries],
    };
  }

  private isNumberArray(value: any): value is number[] {
    return Array.isArray(value) && typeof value[0] === 'number';
  }

  private isNumberArrayArray(value: any): value is number[][] {
    return Array.isArray(value[0]) && typeof value[0]?.[0] === 'number';
  }

  private isObjectNumberArray(value: any): value is Record<string, number>[] {
    const firstItem = value[0];
    if (typeof firstItem !== 'object') {
      return false;
    }

    const objectKeys = Object.keys(firstItem);
    return (
      objectKeys.length > 0 &&
      typeof firstItem === 'object' &&
      typeof firstItem[objectKeys[0]!] === 'number'
    );
  }

  @action playPause() {
    if (this.isPlaying) {
      this.isPlaying = false;
    } else {
      if (this.isAnimationFinished) {
        this.animationCursor = 0.01;
      }
      this.startAnimation();
    }
  }

  @action setSpeed(value: number) {
    this.speed = value;
  }

  private getDatasetIndex(times: number[]) {
    const lastIndex = Math.max(0, times.length - 1);
    // The epsilon keeps a cursor set from a step index (see seekLiveStep) on
    // that step despite float rounding.
    const index = Math.floor((lastIndex / 100) * this.animationCursor + 1e-9);
    return Math.min(Math.max(0, index), lastIndex);
  }

  willDestroy(): void {
    super.willDestroy();
    clearTimeout(this.initialResultsProgressTimer);
    this.cancelRunningSimulationBatch();
    this.eventBus.off(
      'scenario-value-changed',
      this.restartSimulationIfAutomatic,
    );

    this.storeEventEmitter.off(
      'node',
      'created',
      this.restartSimulationIfAutomatic,
    );
    this.storeEventEmitter.off(
      'node',
      'updated',
      this.restartSimulationIfAutomatic,
    );
    this.storeEventEmitter.off(
      'node',
      'deleted',
      this.restartSimulationIfAutomatic,
    );

    this.storeEventEmitter.off(
      'edge',
      'created',
      this.restartSimulationIfAutomatic,
    );
    this.storeEventEmitter.off(
      'edge',
      'updated',
      this.restartSimulationIfAutomatic,
    );
    this.storeEventEmitter.off(
      'edge',
      'deleted',
      this.restartSimulationIfAutomatic,
    );

    this.zoomedChartResizeObserver?.disconnect();
  }

  @action
  toggleDropdown() {
    this.floatingToolbarDropdownManager.togglePin('simulateModal');
  }

  // Opening the panel already runs a simulation (onOpen). A pinned panel stays
  // open, so a click on "Simulate" there starts the next run instead of
  // closing it. An open panel that is not pinned closes as before.
  @action simulateFromTrigger(dd: { isOpen: boolean; disabled: boolean }) {
    if (
      dd.isOpen &&
      !dd.disabled &&
      this.floatingToolbarDropdownManager.isSimulateDropdownPinned
    ) {
      this.restartSimulation();
    }
  }

  @action
  async downloadSimulationResults() {
    await this.downloadResultAsJson(
      this.resultPayload,
      this.simulatedScenario
        ? new Map(Object.entries(this.simulatedScenario.values))
        : this.inMemoryScenario,
    );
  }

  @action
  async downloadStoredResultAsJson() {
    if (!this.selectedStoredResult) return;
    await this.downloadResultAsJson(
      this.selectedStoredResult.result,
      new Map(Object.entries(this.selectedStoredResult.scenario)),
    );
  }

  private async downloadResultAsJson(
    simulationResult:
      | (SimulationResult & {
          batchResults?: SimulationResult[];
          batchScenarios?: Record<string, number>[];
        })
      | null
      | undefined,
    scenario: Map<string, number>,
  ) {
    if (!simulationResult) {
      return;
    }

    // Get the model name from the related model
    const model = await this.args.model.model;
    const modelName = model?.internalName || 'model';

    const resultWithNodeNames = async (result: SimulationResult) => {
      const transformed = {
        times: result.times,
        nodes: {} as Record<string, unknown>,
      };
      for (const [nodeId, nodeData] of Object.entries(result.nodes)) {
        try {
          const node = await this.store.findRecord<Node>('node', nodeId);
          transformed.nodes[node.name || nodeId] = nodeData;
        } catch {
          transformed.nodes[nodeId] = nodeData;
        }
      }
      return transformed;
    };
    const resultsWithNodeNames = await resultWithNodeNames(simulationResult);
    const batchResultsWithNodeNames = simulationResult.batchResults
      ? await Promise.all(
          simulationResult.batchResults.map((result) =>
            resultWithNodeNames(result),
          ),
        )
      : undefined;

    // Transform scenario to use node names instead of UUIDs
    const scenarioWithNodeNames: Record<string, number> = {};
    for (const [nodeId, value] of scenario.entries()) {
      try {
        const node = await this.store.findRecord<Node>('node', nodeId);
        const nodeName = node.name || nodeId; // fallback to UUID if name is empty
        scenarioWithNodeNames[nodeName] = value;
      } catch (error) {
        // If node can't be found, keep the original UUID
        scenarioWithNodeNames[nodeId] = value;
      }
    }

    // Prepare the data for download
    const downloadData = {
      metadata: {
        modelId: this.args.model.id,
        modelName: modelName,
        version: `${this.args.model.majorVersion}.${this.args.model.minorVersion}.${this.args.model.draftVersion}`,
        timeStart: this.args.model.timeStart,
        timeLength: this.args.model.timeLength,
        timeEnd: this.simulationEndTime,
        downloadTimestamp: new Date().toISOString(),
      },
      scenario: scenarioWithNodeNames,
      results: resultsWithNodeNames,
      ...(batchResultsWithNodeNames
        ? { batchResults: batchResultsWithNodeNames }
        : {}),
      ...(simulationResult.batchScenarios
        ? { batchScenarios: simulationResult.batchScenarios }
        : {}),
    };

    // Create and download the file
    downloadUtf8Json(
      downloadData,
      `simulation-results-${modelName}-${new Date().toISOString().split('T')[0]}.json`,
    );
  }

  get isChartDownloadDisabled() {
    // The chart is cleared and reassigned across a restart while
    // simulationTask is still running, so gate on both to avoid downloading a
    // blank chart mid-restart.
    return !this.chart || this.simulationTask.isRunning;
  }

  get isStoredChartDownloadDisabled() {
    return !this.storedChart;
  }

  // The maps the live panel and the stored results show, while shown. Plain
  // fields: the maps register while rendering, and nothing renders from them.
  private liveMapApi: SimulationResultMapApi | null = null;
  private storedMapApi: SimulationResultMapApi | null = null;

  @action registerLiveMap(api: SimulationResultMapApi) {
    this.liveMapApi = api;
  }

  @action unregisterLiveMap(api: SimulationResultMapApi) {
    if (this.liveMapApi === api) this.liveMapApi = null;
  }

  @action registerStoredMap(api: SimulationResultMapApi) {
    this.storedMapApi = api;
  }

  @action unregisterStoredMap(api: SimulationResultMapApi) {
    if (this.storedMapApi === api) this.storedMapApi = null;
  }

  // With the map view chosen, the image button downloads the map.
  @action
  async downloadChartPng() {
    if (this.isScatterMapShown && this.liveMapApi) {
      const dataset = this.currentDataset as ScatterPlotDataset;
      await this.downloadMapPng(
        this.liveMapApi,
        dataset.times,
        this.scatterStepIndex,
      );
      return;
    }
    await this.downloadChartAsPng(this.chart, this.isChartDownloadDisabled);
  }

  @action
  async downloadStoredChartPng() {
    if (
      this.isScatterMapShown &&
      this.storedMapApi &&
      this.storedCurrentDataset
    ) {
      await this.downloadMapPng(
        this.storedMapApi,
        this.storedCurrentDataset.times,
        this.storedScatterStepIndex,
      );
      return;
    }
    await this.downloadChartAsPng(
      this.storedChart,
      this.isStoredChartDownloadDisabled,
    );
  }

  private async downloadMapPng(
    api: SimulationResultMapApi,
    times: number[],
    index: number,
  ) {
    const caption = formatTimeStep(
      this.intl,
      times,
      index,
      this.args.model.timeUnits,
    );
    await this.downloadFile(
      api.toPng(caption),
      `simulation-map-step-${index + 1}`,
      'png',
    );
  }

  // GeoJSON export of coordinate results: offered on the scatter tab when
  // points lie at longitudes/latitudes.
  @cached
  get liveHasGeoPoints() {
    const dataset = this.currentDataset as ScatterPlotDataset | null;
    return Boolean(
      this.activeTab === TabName.ScatterPlot &&
        dataset?.hasPointOutputs !== undefined &&
        hasGeographicPoints(dataset.series),
    );
  }

  @cached
  get storedHasGeoPoints() {
    const dataset = this.storedCurrentDataset as ScatterPlotDataset | null;
    return Boolean(
      this.activeTab === TabName.ScatterPlot &&
        dataset?.hasPointOutputs !== undefined &&
        hasGeographicPoints(dataset.series),
    );
  }

  @action
  async downloadLiveGeoJson() {
    if (!this.liveHasGeoPoints) return;
    await this.downloadGeoJson(this.currentDataset as ScatterPlotDataset);
  }

  @action
  async downloadStoredGeoJson() {
    if (!this.storedHasGeoPoints) return;
    await this.downloadGeoJson(this.storedCurrentDataset as ScatterPlotDataset);
  }

  private async downloadGeoJson(dataset: ScatterPlotDataset) {
    const geoJson = scatterGeoJson(
      dataset.series,
      dataset.times,
      dataset.agentGroups ?? [],
      this.args.model.timeUnits,
    );
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(geoJson)], {
        type: 'application/geo+json;charset=utf-8',
      }),
    );
    try {
      await this.downloadFile(url, 'simulation-points', 'geojson');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Saves `href` as simulation-...-<model>-<date>.<extension>.
  private async downloadFile(href: string, prefix: string, extension: string) {
    const model = await this.args.model.model;
    const modelName = (model?.internalName || 'model')
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/^-|-$/g, '');
    const link = document.createElement('a');
    link.href = href;
    link.download = `${prefix}-${modelName}-${new Date().toISOString().split('T')[0]}.${extension}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  @action
  async downloadStoredChartCardPng(cardId: string, title: string) {
    const chart = this.storedCharts.get(cardId);
    await this.downloadChartAsPng(chart, !chart, title);
  }

  // An exported image has to explain itself, but the on-screen charts either
  // have no legend or a paginated one. So the export renders a copy of the
  // chart off-screen with every legend entry laid out in full below the plot,
  // growing the image as tall as that legend needs.
  private getChartPngWithLegend(chart: echarts.ECharts) {
    const option = chart.getOption() as {
      legend?: { data?: unknown[]; selected?: Record<string, boolean> }[];
      grid?: { bottom?: number | string }[];
      series?: { name?: string; silent?: boolean }[];
    };
    const existingLegend = option.legend?.[0];
    // A curated legend list (e.g. the chart editor's) already leaves out the
    // invisible helper series that draw spread bands; otherwise those helpers
    // are the silent series, so list every other named series.
    const names = (
      existingLegend?.data?.length
        ? existingLegend.data.map((item) =>
            typeof item === 'string' ? item : (item as { name: string }).name,
          )
        : (option.series ?? [])
            .filter((series) => !series.silent)
            .map((series) => series.name)
    ).filter((name): name is string => Boolean(name));
    const uniqueNames = [...new Set(names)];

    const exportPng = (target: echarts.ECharts) =>
      target.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: '#ffffff',
      });
    if (!uniqueNames.length) return exportPng(chart);

    const width = chart.getWidth();
    const fontSize = 12;
    const sidePadding = 16;
    const rowHeight = 22;
    const itemGap = 16;
    const iconWidth = 25 + 5;
    // Lay the entries out the way echarts' plain legend wraps them, to know
    // how many rows - and so how much extra image height - they need.
    const context = document.createElement('canvas').getContext('2d');
    if (context) context.font = `${fontSize}px sans-serif`;
    const availableWidth = width - sidePadding * 2;
    let rows = 1;
    let rowWidth = 0;
    for (const name of uniqueNames) {
      const itemWidth =
        iconWidth +
        (context?.measureText(name).width ?? name.length * 7) +
        itemGap;
      if (rowWidth > 0 && rowWidth + itemWidth > availableWidth) {
        rows++;
        rowWidth = 0;
      }
      rowWidth += itemWidth;
    }
    const legendHeight = rows * rowHeight + sidePadding;

    const originalBottom = option.grid?.[0]?.bottom;
    const plotBottom = typeof originalBottom === 'number' ? originalBottom : 60;
    const container = document.createElement('div');
    const exportChart = echarts.init(container, null, {
      width,
      height: chart.getHeight() + legendHeight,
    });
    try {
      exportChart.setOption({
        ...option,
        animation: false,
        grid: (option.grid?.length ? option.grid : [{}]).map((grid, index) =>
          index === 0 ? { ...grid, bottom: plotBottom + legendHeight } : grid,
        ),
        legend: [
          {
            type: 'plain',
            show: true,
            data: uniqueNames,
            selected: existingLegend?.selected,
            orient: 'horizontal',
            left: sidePadding,
            right: sidePadding,
            bottom: sidePadding / 2,
            itemGap,
            textStyle: { fontSize, color: '#333' },
          },
        ],
      });
      return exportPng(exportChart);
    } finally {
      exportChart.dispose();
    }
  }

  private async downloadChartAsPng(
    chart: echarts.ECharts | undefined,
    disabled: boolean,
    filenameSuffix?: string,
  ) {
    if (disabled || !chart) {
      return;
    }

    const model = await this.args.model.model;
    const modelName = model?.internalName || 'model';
    const link = document.createElement('a');
    link.href = this.getChartPngWithLegend(chart);
    const safeSuffix = filenameSuffix
      ?.trim()
      .replace(/[^a-z0-9_-]+/gi, '-')
      .replace(/^-|-$/g, '');
    link.download = `simulation-chart-${modelName}${safeSuffix ? `-${safeSuffix}` : ''}-${new Date().toISOString().split('T')[0]}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
}
