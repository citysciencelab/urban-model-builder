import Component from '@glimmer/component';
import { service } from '@ember/service';
import { action } from '@ember/object';

import type Scenario from 'hcu-urban-model-builder-client/models/scenario';
import type ScenariosValue from 'hcu-urban-model-builder-client/models/scenarios-value';
import type EventBus from 'hcu-urban-model-builder-client/services/event-bus';
import type Store from '@ember-data/store';
import type StoreEventEmitterService from 'hcu-urban-model-builder-client/services/store-event-emitter';
import { tracked } from '@glimmer/tracking';
import type ModelsVersion from 'hcu-urban-model-builder-client/models/models-version';
import type FeathersService from 'hcu-urban-model-builder-client/services/feathers';
import type ScenarioSelectionService from 'hcu-urban-model-builder-client/services/scenario-selection';
import type EmberReactConnectorService from 'hcu-urban-model-builder-client/services/ember-react-connector';
import type Node from 'hcu-urban-model-builder-client/models/node';
import { htmlSafe } from '@ember/template';
import {
  normalizeTag,
  tagColor,
} from 'hcu-urban-model-builder-client/utils/scenario-tags';

export interface SidebarGeneralViewsScenariosSignature {
  // The arguments accepted by the component
  Args: {
    modelVersion: ModelsVersion;
  };
  // Any blocks yielded by the component
  Blocks: {
    default: [];
  };
  // The element to which `...attributes` is applied in the component template
  Element: null;
}

export default class SidebarGeneralViewsScenariosComponent extends Component<SidebarGeneralViewsScenariosSignature> {
  @service declare eventBus: EventBus;
  @service() declare storeEventEmitter: StoreEventEmitterService;
  @service declare store: Store;
  @service declare feathers: FeathersService;
  @service declare scenarioSelection: ScenarioSelectionService;
  @service declare emberReactConnector: EmberReactConnectorService;

  // Search and tag filter only narrow what is shown; values are unaffected.
  @tracked searchTerm = '';
  @tracked activeTags: string[] = [];
  // Node whose tags are being edited, if any.
  @tracked tagEditorNodeId: string | null = null;

  @tracked defaultScenario: Scenario | null = null;
  @tracked scenarioValues: ScenariosValue[] = [];
  @tracked namedScenarios: Scenario[] = [];
  @tracked selectedScenario: Scenario | null = null;
  @tracked scenarioName = '';
  @tracked isSavingScenario = false;
  @tracked scenarioSaveError = false;
  @tracked showResetConfirmModal = false;
  @tracked showDeleteConfirmModal = false;
  @tracked isDeletingScenario = false;
  @tracked scenarioDeleteError = false;
  // Named scenario id -> (node id -> value), used to recognise when the
  // working values match a preset.
  @tracked presetValues = new Map<string, Map<string, number>>();
  // Bumped on every load, so an older load that finishes last can't overwrite
  // a newer one.
  private loadToken = 0;

  get canDeleteSelectedScenario() {
    return (
      this.args.modelVersion.canManageScenarios &&
      !!this.activeScenario &&
      !this.activeScenario.isDefault
    );
  }

  // The scenario whose values equal the working values. The explicitly
  // selected one wins if several presets hold the same values.
  get matchingScenario(): Scenario | null {
    if (!this.defaultScenario) return null;
    const candidates = new Set(
      [
        this.selectedScenario,
        this.defaultScenario,
        ...this.namedScenarios,
      ].filter((scenario): scenario is Scenario => !!scenario),
    );
    for (const scenario of candidates) {
      if (this.matchesScenario(scenario)) return scenario;
    }
    return null;
  }

  // While the values match no scenario, the dropdown keeps showing the one
  // they were last derived from.
  get activeScenario() {
    return this.matchingScenario ?? this.selectedScenario;
  }

  get hasScenarioChanges() {
    return !!this.defaultScenario && !this.matchingScenario;
  }

  get selectedScenarioId() {
    return this.activeScenario?.id ?? this.defaultScenario?.id ?? '';
  }

  matchesScenario(scenario: Scenario) {
    if (scenario === this.defaultScenario) {
      return !this.scenarioValues.some((value) =>
        this.isChangedFromDefault(value),
      );
    }
    const preset = this.presetValues.get(scenario.id!);
    if (!preset) return false;
    // Applying a preset resets the parameters it doesn't cover to their
    // defaults, so those have to be at their default to match.
    return this.scenarioValues.every(
      (value) =>
        Number(value.value) ===
        (preset.get(this.nodeIdOf(value)) ?? this.defaultValueOf(value)),
    );
  }

  // The working values are the default scenario's own records, so their
  // persisted state is the default. Moving a slider away and back leaves the
  // record dirty but unchanged, hence the value comparison.
  @action isChangedFromDefault(scenarioValue: ScenariosValue) {
    return Number(scenarioValue.value) !== this.defaultValueOf(scenarioValue);
  }

  defaultValueOf(scenarioValue: ScenariosValue) {
    if (!scenarioValue.hasDirtyAttributes) return Number(scenarioValue.value);
    const change = scenarioValue.changedAttributes()['value'];
    return Number(change ? change[0] : scenarioValue.value);
  }

  @action nodeIdOf(scenarioValue: ScenariosValue) {
    return scenarioValue.belongsTo('nodes').id() ?? '';
  }

  nodeOf(scenarioValue: ScenariosValue) {
    return scenarioValue.belongsTo('nodes').value() as Node | null;
  }

  @action tagsOf(scenarioValue: ScenariosValue): string[] {
    return (this.nodeOf(scenarioValue)?.data as { tags?: string[] })?.tags ?? [];
  }

  // Every tag used on this model's inputs, for the filter and suggestions.
  get allTags() {
    const tags = new Set(this.scenarioValues.flatMap((value) => this.tagsOf(value)));
    return [...tags].sort((a, b) => a.localeCompare(b));
  }

  get visibleScenarioValues() {
    const term = this.searchTerm.trim().toLowerCase();
    return this.scenarioValues.filter((value) => {
      const tags = this.tagsOf(value);
      if (
        this.activeTags.length &&
        !this.activeTags.some((tag) => tags.includes(tag))
      ) {
        return false;
      }
      if (!term) return true;
      const name = this.nodeOf(value)?.name?.toLowerCase() ?? '';
      return (
        name.includes(term) ||
        tags.some((tag) => tag.toLowerCase().includes(term))
      );
    });
  }

  get isFiltering() {
    return !!this.searchTerm.trim() || this.activeTags.length > 0;
  }

  @action updateSearch(event: Event) {
    this.searchTerm = (event.target as HTMLInputElement).value;
  }

  @action clearFilters() {
    this.searchTerm = '';
    this.activeTags = [];
  }

  @action isTagActive(tag: string) {
    return this.activeTags.includes(tag);
  }

  @action toggleTagFilter(tag: string) {
    this.activeTags = this.isTagActive(tag)
      ? this.activeTags.filter((active) => active !== tag)
      : [...this.activeTags, tag];
  }

  @action tagStyle(tag: string) {
    return htmlSafe(`--scenario-tag-color: ${tagColor(tag)}`);
  }

  // Tagged cards carry their first tag's colour as an accent stripe.
  @action cardStyle(scenarioValue: ScenariosValue) {
    const [tag] = this.tagsOf(scenarioValue);
    return tag ? this.tagStyle(tag) : undefined;
  }

  @action isEditingTags(scenarioValue: ScenariosValue) {
    return this.tagEditorNodeId === this.nodeIdOf(scenarioValue);
  }

  @action toggleTagEditor(scenarioValue: ScenariosValue) {
    this.tagEditorNodeId = this.isEditingTags(scenarioValue)
      ? null
      : this.nodeIdOf(scenarioValue);
  }

  @action focusElement(element: HTMLElement) {
    element.focus();
  }

  @action onTagInputKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      this.tagEditorNodeId = null;
    }
  }

  @action async addTag(scenarioValue: ScenariosValue, event: SubmitEvent) {
    event.preventDefault();
    const input = (event.target as HTMLFormElement).elements.namedItem(
      'tag',
    ) as HTMLInputElement;
    const tag = normalizeTag(input.value);
    input.value = '';
    if (!tag) return;
    // Reuse an existing tag's spelling, so "förderung" joins "Förderung".
    const existing =
      this.allTags.find((known) => known.toLowerCase() === tag.toLowerCase()) ??
      tag;
    const tags = this.tagsOf(scenarioValue);
    if (tags.includes(existing)) return;
    await this.saveTags(scenarioValue, [...tags, existing]);
  }

  @action async removeTag(scenarioValue: ScenariosValue, tag: string) {
    await this.saveTags(
      scenarioValue,
      this.tagsOf(scenarioValue).filter((known) => known !== tag),
    );
    if (!this.allTags.includes(tag)) {
      this.activeTags = this.activeTags.filter((active) => active !== tag);
    }
  }

  private async saveTags(scenarioValue: ScenariosValue, tags: string[]) {
    const node = this.nodeOf(scenarioValue);
    if (!node) return;
    const data: Record<string, unknown> = { ...(node.data ?? {}) };
    if (tags.length) {
      data['tags'] = tags;
    } else {
      delete data['tags'];
    }
    await this.emberReactConnector.save('node', node.id!, { data });
  }

  // Called after every manual change: once the values match a scenario, it
  // becomes the selection the dropdown falls back to.
  syncSelectedScenario() {
    this.selectedScenario = this.matchingScenario ?? this.selectedScenario;
    this.publishActivePreset();
  }

  // Tells the simulation which preset the working values equal, so a run
  // started now can record it.
  publishActivePreset() {
    const preset = this.matchingScenario;
    this.scenarioSelection.setActivePreset(
      this.args.modelVersion.id!,
      preset && !preset.isDefault
        ? { id: preset.id!, name: preset.name }
        : null,
    );
  }

  async loadPresetValues(scenarios: Scenario[]) {
    const entries = await Promise.all(
      scenarios.map(async (scenario) => {
        const values = await scenario.scenariosValues;
        const byNode = new Map(
          values.map((value) => [this.nodeIdOf(value), Number(value.value)]),
        );
        return [scenario.id!, byNode] as const;
      }),
    );
    return new Map(entries);
  }

  @action updateBoolParameter(
    scenario: Scenario,
    boolScenarioValue: ScenariosValue,
  ) {
    boolScenarioValue.value = boolScenarioValue.value == 0 ? 1 : 0;
    this.eventBus.emit('scenario-value-changed', {
      scenario,
      boolScenarioValue,
    });
    this.syncSelectedScenario();
  }

  @action handleScenarioSliderValueChange(
    scenario: Scenario,
    scenarioValue: ScenariosValue,
  ) {
    this.eventBus.emit('scenario-value-changed', {
      scenario,
      scenarioValue,
    });
    this.syncSelectedScenario();
  }

  @action handleScenarioSelectValueChange(
    scenario: Scenario,
    scenarioValue: ScenariosValue,
    newValue: { value: number; label: string },
  ) {
    scenarioValue.value = newValue.value;
    this.eventBus.emit('scenario-value-changed', {
      scenario,
      scenarioValue,
    });
    this.syncSelectedScenario();
  }

  @action async saveDefaultScenario(
    defaultScenario: Scenario,
    saveAction: any,
  ) {
    const values = await defaultScenario.scenariosValues;
    await saveAction(async () => {
      for (const value of values) {
        await value.save();
      }
    });
    // The saved values are the new defaults, which can change what matches.
    this.syncSelectedScenario();
  }

  @action async loadDefaultScenario(modelsVersion: ModelsVersion) {
    const loadToken = ++this.loadToken;
    const isStale = () =>
      loadToken !== this.loadToken || this.isDestroying || this.isDestroyed;

    const defaultScenarios = (await this.store.query('scenario', {
      modelsVersionsId: modelsVersion.id,
      isDefault: true,
    })) as Scenario[];
    if (isStale()) return;
    if (defaultScenarios.length === 0) {
      this.defaultScenario = null;
      this.scenarioValues = [];
      this.publishActivePreset();
      return;
    }
    const defaultScenario = defaultScenarios[0] as Scenario;
    const scenarioValues = [...(await defaultScenario.scenariosValues)];
    if (isStale()) return;
    this.defaultScenario = defaultScenario;
    this.scenarioValues = scenarioValues;
    this.selectedScenario ??= this.defaultScenario;

    let namedScenarios: Scenario[] = [];
    let presetValues = new Map<string, Map<string, number>>();
    try {
      namedScenarios = (
        (await this.store.query('scenario', {
          modelsVersionsId: modelsVersion.id,
          isDefault: false,
        })) as Scenario[]
      ).filter((scenario) => !scenario.isDefault);
      presetValues = await this.loadPresetValues(namedScenarios);
    } catch {
      // Named presets are optional; a failed preset request must never hide
      // the model's editable default parameters.
      namedScenarios = [];
    }
    if (isStale()) return;
    this.namedScenarios = namedScenarios;
    this.presetValues = presetValues;
    this.publishActivePreset();
  }

  @action updateScenarioName(event: Event) {
    this.scenarioName = (event.target as HTMLInputElement).value;
  }

  @action async selectScenario(event: Event) {
    if (!this.defaultScenario) return;
    const id = (event.target as HTMLSelectElement).value;
    const scenario = [this.defaultScenario, ...this.namedScenarios].find(
      (candidate) => candidate.id === id,
    );
    if (!scenario) return;

    if (scenario === this.defaultScenario) {
      this.resetToDefaults();
      return;
    }

    // Start from the defaults so parameters the preset doesn't cover don't
    // keep values from the previously selected scenario.
    const targetValues = await scenario.scenariosValues;
    const valuesByNode = new Map(
      targetValues.map((value) => [this.nodeIdOf(value), Number(value.value)]),
    );
    this.presetValues = new Map(this.presetValues).set(
      scenario.id!,
      valuesByNode,
    );
    for (const workingValue of this.scenarioValues) {
      const value = valuesByNode.get(this.nodeIdOf(workingValue));
      if (value === undefined) {
        if (!workingValue.hasDirtyAttributes) continue;
        workingValue.rollbackAttributes();
      } else {
        workingValue.value = value;
      }
      this.emitScenarioValueChanged(workingValue);
    }
    this.selectedScenario = scenario;
    this.publishActivePreset();
  }

  @action resetToDefaults() {
    for (const workingValue of this.scenarioValues) {
      if (!workingValue.hasDirtyAttributes) continue;
      workingValue.rollbackAttributes();
      this.emitScenarioValueChanged(workingValue);
    }
    this.selectedScenario = this.defaultScenario;
    this.scenarioName = '';
    this.scenarioSaveError = false;
    this.publishActivePreset();
  }

  @action openResetConfirm() {
    this.showResetConfirmModal = true;
  }

  @action cancelReset() {
    this.showResetConfirmModal = false;
  }

  @action confirmReset() {
    this.showResetConfirmModal = false;
    this.resetToDefaults();
  }

  @action openDeleteConfirm() {
    this.scenarioDeleteError = false;
    this.showDeleteConfirmModal = true;
  }

  @action cancelDelete() {
    if (this.isDeletingScenario) return;
    this.showDeleteConfirmModal = false;
  }

  // Deleting removes the preset's values via the database cascade. The
  // dropdown falls back to the defaults, so the working values follow.
  @action async confirmDelete() {
    const scenario = this.activeScenario;
    if (!scenario || scenario.isDefault || this.isDeletingScenario) return;
    this.isDeletingScenario = true;
    this.scenarioDeleteError = false;
    try {
      const scenarioId = scenario.id;
      await scenario.destroyRecord();
      this.namedScenarios = this.namedScenarios.filter(
        (item) => item !== scenario,
      );
      const presetValues = new Map(this.presetValues);
      presetValues.delete(scenarioId!);
      this.presetValues = presetValues;
      this.showDeleteConfirmModal = false;
      this.resetToDefaults();
    } catch (error) {
      console.error('Deleting the named scenario failed', error);
      scenario.rollbackAttributes();
      this.scenarioDeleteError = true;
    } finally {
      this.isDeletingScenario = false;
    }
  }

  emitScenarioValueChanged(scenarioValue: ScenariosValue) {
    this.eventBus.emit('scenario-value-changed', {
      scenario: this.defaultScenario,
      scenarioValue,
    });
  }

  // The preset and its values are created in one request (and one database
  // transaction), so a failure leaves nothing behind and the store doesn't
  // emit an event per value.
  @action async saveNamedScenario() {
    const name = this.scenarioName.trim();
    if (
      !name ||
      !this.defaultScenario ||
      this.isSavingScenario ||
      !this.args.modelVersion.canManageScenarios
    ) {
      return;
    }
    this.isSavingScenario = true;
    this.scenarioSaveError = false;
    try {
      const values = this.scenarioValues
        .map((value) => ({
          nodesId: this.nodeIdOf(value),
          value: Number(value.value),
        }))
        .filter((value) => value.nodesId);
      const created = await (
        this.feathers.app.service('scenarios') as any
      ).create({
        name,
        isDefault: false,
        modelsVersionsId: this.args.modelVersion.id,
        values,
      });
      const scenario = this.feathers.pushRecordIntoStore(
        'scenario',
        created,
      ) as unknown as Scenario;
      this.presetValues = new Map(this.presetValues).set(
        scenario.id!,
        new Map(values.map((value) => [value.nodesId, value.value])),
      );
      this.namedScenarios = [
        ...this.namedScenarios.filter((item) => item.id !== scenario.id),
        scenario,
      ];
      this.selectedScenario = scenario;
      this.scenarioName = '';
      this.publishActivePreset();
    } catch (error) {
      console.error('Saving the named scenario failed', error);
      this.scenarioSaveError = true;
    } finally {
      this.isSavingScenario = false;
    }
  }

  @action scenarioValuesServiceChangeListener() {
    this.loadDefaultScenario(this.args.modelVersion);
  }

  @action addEventListeners() {
    this.storeEventEmitter.on(
      'node',
      'deleted',
      this.scenarioValuesServiceChangeListener,
    );
    this.storeEventEmitter.on(
      'scenarios-value',
      'deleted',
      this.scenarioValuesServiceChangeListener,
    );
    this.storeEventEmitter.on(
      'scenarios-value',
      'created',
      this.scenarioValuesServiceChangeListener,
    );
  }

  @action removeEventListeners() {
    this.storeEventEmitter.off(
      'node',
      'deleted',
      this.scenarioValuesServiceChangeListener,
    );
    this.storeEventEmitter.off(
      'scenarios-value',
      'deleted',
      this.scenarioValuesServiceChangeListener,
    );
    this.storeEventEmitter.off(
      'scenarios-value',
      'created',
      this.scenarioValuesServiceChangeListener,
    );
  }
}
