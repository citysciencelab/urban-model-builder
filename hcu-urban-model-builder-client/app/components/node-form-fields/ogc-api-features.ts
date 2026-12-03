import { cached } from '@ember-data/tracking';
import { action } from '@ember/object';
import { service } from '@ember/service';
import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { TrackedAsyncData } from 'ember-async-data';
import { task, timeout } from 'ember-concurrency';
import type Node from 'hcu-urban-model-builder-client/models/node';
import type ModelsVersion from 'hcu-urban-model-builder-client/models/models-version';
import type OgcApiFeaturesService from 'hcu-urban-model-builder-client/services/ogc-api-features';
import type { TrackedChangeset } from 'hcu-urban-model-builder-client/utils/tracked-changeset';
import type IntlService from 'ember-intl/services/intl';
import {
  COORDINATES_KEY,
  DEFAULT_OGC_ENDPOINT,
  GEOMETRY_KEY,
  customSourceEndpoint,
  isGeometryProperty,
  isSingleApiEndpoint,
  numericFeatureValues,
  resolveFeatureSource,
  transformFeatures,
  type Nodes,
  type OgcEndpoint,
} from 'hcu-urban-model-builder-backend';

export interface NodeFormFieldsOgcApiFeaturesSignature {
  // The arguments accepted by the component
  Args: {
    changeset: TrackedChangeset<Node>;
    modelsVersion?: ModelsVersion;
  };
  // Any blocks yielded by the component
  Blocks: {
    default: [];
  };
  // The element to which `...attributes` is applied in the component template
  Element: null;
}

// Endpoint select option to enter any OGC API Features or WFS URL.
export const CUSTOM_SOURCE_OPTION = { id: '__custom__', custom: true } as const;

type EndpointOption = OgcEndpoint | typeof CUSTOM_SOURCE_OPTION;

/**
 * Form of the OAF/ WFS primitive: features from an endpoint configured on the model version or from a custom
 * source URL (OGC API Features or WFS). The body is in `ogc-api-features/sections.hbs`.
 */
export default class NodeFormFieldsOgcApiFeaturesComponent extends Component<NodeFormFieldsOgcApiFeaturesSignature> {
  readonly DEBOUNCE_MS = 250;
  readonly CUSTOM_SOURCE_OPTION = CUSTOM_SOURCE_OPTION;

  @service declare ogcApiFeatures: OgcApiFeaturesService;
  @service declare intl: IntlService;

  @tracked showPreviewModal = false;

  // Form-only state of the source URL. It belongs to the current changeset, so
  // it resets when the sidebar reuses this component for another node.
  @tracked private sourceState: {
    changeset: TrackedChangeset<Node>;
    sourceUrlInput?: string;
    // "Custom URL" picked in the endpoint select, before a URL is loaded
    customSourceSelected?: boolean;
    invalidSourceUrl?: boolean;
  } | null = null;

  private get currentSourceState() {
    return this.sourceState?.changeset === this.args.changeset
      ? this.sourceState
      : null;
  }

  private updateSourceState(
    patch: Omit<NonNullable<typeof this.sourceState>, 'changeset'>,
  ) {
    this.sourceState = {
      ...this.currentSourceState,
      ...patch,
      changeset: this.args.changeset,
    };
  }

  get sourceUrlInput() {
    return (
      this.currentSourceState?.sourceUrlInput ?? this.nodeData.sourceUrl ?? ''
    );
  }

  get customSourceSelected() {
    return this.currentSourceState?.customSourceSelected ?? false;
  }

  get invalidSourceUrl() {
    return this.currentSourceState?.invalidSourceUrl ?? false;
  }

  get nodeData() {
    return this.args.changeset.dataProxy.data;
  }

  set nodeData(data: Nodes['data']) {
    this.args.changeset.dataProxy.data = data;
  }

  // --- Source: endpoint, custom URL and api -------------------------------

  get availableOgcEndpoints(): OgcEndpoint[] {
    const endpoints = this.args.modelsVersion?.ogcEndpoints;
    return endpoints && endpoints.length > 0
      ? endpoints
      : [DEFAULT_OGC_ENDPOINT];
  }

  get endpointOptions(): EndpointOption[] {
    return [...this.availableOgcEndpoints, CUSTOM_SOURCE_OPTION];
  }

  get isCustomSource() {
    return this.customSourceSelected || !!this.nodeData.sourceUrl;
  }

  // resolved the same way as in the simulation, so the preselected endpoint is the one that is used
  get featureSource() {
    return resolveFeatureSource(this.nodeData, this.availableOgcEndpoints);
  }

  get selectedEndpoint() {
    return this.featureSource.endpoint;
  }

  get selectedEndpointOption(): EndpointOption {
    return this.isCustomSource ? CUSTOM_SOURCE_OPTION : this.selectedEndpoint;
  }

  // a custom source without a loaded URL has nothing to request yet
  get hasSource() {
    return !this.isCustomSource || !!this.nodeData.sourceUrl;
  }

  get currentBaseUrl() {
    return this.selectedEndpoint.baseUrl;
  }

  get isSingleApiEndpoint() {
    return isSingleApiEndpoint(this.selectedEndpoint);
  }

  // single API endpoints serve their collections from the root; null while no api is selected
  get effectiveApiId(): string | null {
    if (!this.hasSource) return null;
    if (this.isSingleApiEndpoint) return '';
    return this.nodeData.apiId || null;
  }

  get apiInfoUrl() {
    return `${this.currentBaseUrl}/${this.nodeData.apiId}/api`;
  }

  get collectionInfoUrl() {
    const collectionId = this.nodeData.collectionId;
    // WFS feature types have no page of their own
    if (!collectionId || this.sourceKind.value === 'wfs') return null;
    const apiId = this.effectiveApiId;
    if (apiId === null) return null;
    return apiId
      ? `${this.currentBaseUrl}/${apiId}/collections/${collectionId}`
      : `${this.currentBaseUrl}/collections/${collectionId}`;
  }

  @cached
  get availableApis() {
    const baseUrl = this.currentBaseUrl;
    return new TrackedAsyncData(
      this.isSingleApiEndpoint || !this.hasSource
        ? Promise.resolve(null)
        : this.ogcApiFeatures.getAvailableApis(baseUrl),
    );
  }

  get selectedApi() {
    if (this.isSingleApiEndpoint || !this.availableApis.isResolved) {
      return null;
    }

    return (
      this.availableApis.value?.find((api) => api.id === this.nodeData.apiId) ??
      null
    );
  }

  @cached
  get availableCollections() {
    const apiId = this.effectiveApiId;
    const baseUrl = this.currentBaseUrl;

    if (apiId === null) {
      return new TrackedAsyncData(Promise.resolve(null));
    }
    return new TrackedAsyncData(
      this.ogcApiFeatures.getAvailableCollections(apiId, baseUrl),
    );
  }

  // Detected while loading the collections, so it needs no extra request.
  @cached
  get sourceKind() {
    const apiId = this.effectiveApiId;
    const baseUrl = this.currentBaseUrl;
    return new TrackedAsyncData(
      apiId !== null && this.availableCollections.isResolved
        ? this.ogcApiFeatures.getServiceKind(apiId, baseUrl)
        : Promise.resolve(null),
    );
  }

  get selectedCollection() {
    if (!this.availableCollections.isResolved) {
      return null;
    }

    return (
      this.availableCollections.value?.find(
        (collection) => collection.id === this.nodeData.collectionId,
      ) ?? null
    );
  }

  get isCollectionSelectDisabled() {
    return !(
      this.effectiveApiId !== null && this.availableCollections.isResolved
    );
  }

  get loadError(): string | null {
    for (const data of [
      this.availableApis,
      this.availableCollections,
      this.propertiesSchema,
      this.currentQueryResult,
    ]) {
      if (data.isRejected) {
        return (data.error as Error)?.message ?? String(data.error);
      }
    }
    return null;
  }

  // --- Request: properties, counts and preview ----------------------------

  @cached
  get propertiesSchema() {
    const apiId = this.effectiveApiId;
    const collectionId = this.nodeData.collectionId;
    const baseUrl = this.currentBaseUrl;

    const fetch = async () => {
      if (apiId === null || !collectionId) {
        return null;
      }

      const properties = await this.ogcApiFeatures.getPropertiesSchema(
        apiId,
        collectionId,
        baseUrl,
      );

      // geometry is controlled by the include geometry toggle and added to the request automatically
      return Object.entries(properties)
        .filter(([, property]) => !isGeometryProperty(property))
        .map(([id, property]) => ({
          id: id,
          ...property,
          title: property.title || id,
          type: property.type || 'string',
        }));
    };
    return new TrackedAsyncData(fetch());
  }

  get selectedProperties() {
    if (!this.propertiesSchema.isResolved || !this.propertiesSchema.value) {
      return [];
    }
    // properties that no longer exist in the collection are ignored
    return (
      this.nodeData.query?.['properties']
        ?.map((id: string) =>
          this.propertiesSchema.value!.find((property) => property.id === id),
        )
        .filter(Boolean) ?? []
    );
  }

  // All features of the node's own query with geometry and all properties, for the output options and counts.
  @cached
  get numericOutputFeatures() {
    const apiId = this.effectiveApiId;
    const baseUrl = this.currentBaseUrl;
    const { collectionId, query } = this.nodeData;
    return new TrackedAsyncData(
      apiId !== null && collectionId
        ? this.ogcApiFeatures.fetchFeatures(
            apiId,
            collectionId,
            { ...query, skipGeometry: false, properties: [] },
            baseUrl,
          )
        : Promise.resolve(null),
    );
  }

  @cached
  get currentQueryResult() {
    const fetch = async () => {
      const apiId = this.effectiveApiId;
      const collectionId = this.nodeData.collectionId;
      const query = this.nodeData.query;

      if (apiId === null || !collectionId || !query) {
        return null;
      }

      return this.queryTask.perform(apiId, collectionId, {
        ...query,
        skipGeometry: false,
        properties: [],
        limit: 2,
      });
    };

    return new TrackedAsyncData(fetch());
  }

  get previewFeatures() {
    if (this.nodeData.dataTransform?.count) {
      return String(this.countOutputValue ?? '');
    }
    if (!this.currentQueryResult.isResolved) {
      return '';
    }
    const features = this.currentQueryResult.value?.features ?? [];

    return transformFeatures(
      features,
      this.nodeData.dataTransform?.keyProperty,
      this.nodeData.dataTransform?.valueProperties,
      true,
    );
  }

  // Total reported by the source; null when the source does not report one.
  get reportedMatchCount() {
    return (
      this.currentQueryResult.value?.numberMatched ??
      this.numericOutputFeatures.value?.numberMatched ??
      null
    );
  }

  // Features the node's own query (limit/offset) actually loads.
  get loadedFeatureCount() {
    return this.numericOutputFeatures.value?.features.length ?? null;
  }

  // What the simulation outputs with "count only" (see primitive-factory).
  get countOutputValue() {
    return this.reportedMatchCount ?? this.loadedFeatureCount;
  }

  get numberOfAllMatchingFeatures() {
    if (this.reportedMatchCount !== null) {
      return this.reportedMatchCount;
    }
    const loaded = this.loadedFeatureCount;
    if (loaded === null) {
      return null;
    }
    // Without a reported total, a full page means there may be more.
    const limit = this.nodeData.query?.limit;
    return limit !== undefined && loaded >= limit ? `${loaded}+` : loaded;
  }

  get numberOfCurrentMatchingFeatures() {
    return this.loadedFeatureCount;
  }

  // --- Output: values, key, count and coordinates -------------------------

  get hasCoordinates() {
    return (this.numericOutputFeatures.value?.features ?? []).some(
      (feature) => feature.geometry,
    );
  }

  /**
   * Everything the primitive can output, in one grouped select: coordinates,
   * raw attribute values and numbers found in the features. All of them are
   * stored together in `dataTransform.valueProperties`.
   */
  @cached
  get outputValueGroups() {
    const coordinates = this.hasCoordinates
      ? [
          {
            id: COORDINATES_KEY,
            title: this.intl.t('components.ogc_api.coordinates_output'),
          },
        ]
      : [];

    const attributes = this.filterBySelectedProperties(
      this.propertiesSchema.value ?? [],
    ).map(({ id, title }: { id: string; title?: string }) => ({
      id,
      title: title ?? id,
    }));
    if (!this.nodeData.query?.skipGeometry) {
      attributes.push({ id: GEOMETRY_KEY, title: 'Geometry' });
    }

    const paths = new Set<string>();
    for (const feature of this.numericOutputFeatures.value?.features ?? []) {
      Object.keys(numericFeatureValues(feature)).forEach((path) =>
        paths.add(path),
      );
    }
    const numbers = [...paths]
      .sort()
      .map((path) => ({ id: `__numeric__:${path}`, title: path }));

    return [
      {
        groupName: this.intl.t('components.ogc_api.value_groups.coordinates'),
        options: coordinates,
      },
      {
        groupName: this.intl.t('components.ogc_api.value_groups.attributes'),
        options: attributes,
      },
      {
        groupName: this.intl.t('components.ogc_api.value_groups.numbers'),
        options: numbers,
      },
    ].filter((group) => group.options.length > 0);
  }

  get selectedOutputValues() {
    const ids = this.nodeData.dataTransform?.valueProperties ?? [];
    return this.outputValueGroups
      .flatMap((group) => group.options)
      .filter((option) => ids.includes(option.id));
  }

  get hasOutputValues() {
    return (this.nodeData.dataTransform?.valueProperties?.length ?? 0) > 0;
  }

  get keyOptions() {
    return this.filterBySelectedProperties(
      this.propertiesSchema.value ?? [],
    ).filter(
      (property: { type: string }) =>
        property.type === 'string' || property.type === 'integer',
    );
  }

  get selectedKeyProperty() {
    const keyProperty = this.nodeData.dataTransform?.keyProperty;
    return (
      this.keyOptions.find(
        (property: { id: string }) => property.id === keyProperty,
      ) ?? null
    );
  }

  get isCoordinatesOutput() {
    const { valueProperties, count } = this.nodeData.dataTransform ?? {};
    return !count && Boolean(valueProperties?.includes(COORDINATES_KEY));
  }

  // Coordinates are meant for point data; any other geometry is reduced to
  // the centre of its bounding box, which the points checklist warns about.
  get nonPointGeometries() {
    const features = (this.numericOutputFeatures.value?.features ?? []).filter(
      (feature) => feature.geometry,
    );
    const nonPoints = features.filter(({ geometry }) => {
      if (geometry!.type === 'Point') return false;
      // WFS sources often wrap a single point as a MultiPoint.
      return !(
        geometry!.type === 'MultiPoint' && geometry!.coordinates?.length === 1
      );
    });
    if (nonPoints.length === 0) {
      return null;
    }
    return {
      count: nonPoints.length,
      total: features.length,
      types: [...new Set(nonPoints.map(({ geometry }) => geometry!.type))].join(
        ', ',
      ),
    };
  }

  // The simulation results only draw a node as points when its value is a
  // plain list (or keyed map) of [x, y] pairs.
  get isCoordinatesOnlyOutput() {
    const { valueProperties, count } = this.nodeData.dataTransform ?? {};
    return (
      !count &&
      valueProperties?.length === 1 &&
      valueProperties[0] === COORDINATES_KEY
    );
  }

  private filterBySelectedProperties<T extends { id: string }>(
    properties: T[],
  ): T[] {
    const selected = this.nodeData.query?.properties;
    return selected?.length
      ? properties.filter((property) => selected.includes(property.id))
      : [...properties];
  }

  // --- Actions -------------------------------------------------------------

  @action
  onEndpointSelected(option: EndpointOption) {
    if ('custom' in option) {
      // the URL is applied once it is loaded
      this.updateSourceState({ customSourceSelected: true });
      return;
    }
    this.updateSourceState({
      customSourceSelected: false,
      sourceUrlInput: '',
      invalidSourceUrl: false,
    });
    // the endpoint is copied to the node so it still works if it is removed from the model version
    this.nodeData.endpointId = option.id;
    this.nodeData.baseUrl = option.baseUrl;
    this.nodeData.apiType = option.apiType;
    delete this.nodeData.sourceUrl;

    if (option.apiType === 'single-api') {
      this.nodeData.apiId = '';
    } else {
      delete this.nodeData.apiId;
    }
    this.resetSource();
  }

  @action
  onSourceUrlChanged(value: string) {
    this.updateSourceState({ sourceUrlInput: value, invalidSourceUrl: false });
  }

  @action
  loadSource() {
    const sourceUrl = this.sourceUrlInput.trim();
    if (!sourceUrl || sourceUrl === this.nodeData.sourceUrl) {
      return;
    }
    let endpoint: OgcEndpoint;
    try {
      endpoint = customSourceEndpoint(sourceUrl);
    } catch {
      this.updateSourceState({ invalidSourceUrl: true });
      return;
    }
    this.updateSourceState({
      invalidSourceUrl: false,
      customSourceSelected: false,
    });
    this.nodeData.sourceUrl = sourceUrl;
    // copied like a configured endpoint; custom sources serve their collections from the root
    delete this.nodeData.endpointId;
    this.nodeData.baseUrl = endpoint.baseUrl;
    this.nodeData.apiType = endpoint.apiType;
    this.nodeData.apiId = '';
    this.resetSource();
  }

  @action
  onApiSelected(api: NonNullable<this['availableApis']['value']>[number]) {
    this.nodeData.apiId = api.id;
    this.resetSource();
  }

  @action
  onCollectionSelected(collection: { id: string }) {
    this.nodeData.collectionId = collection.id;
    this.nodeData.dataTransform = {};
    this.resetQuery();
  }

  // a new source invalidates the collection, the query and the output
  resetSource() {
    delete this.nodeData.collectionId;
    this.nodeData.dataTransform = {};
    this.nodeData = {
      ...this.nodeData,
    };
    this.resetQuery();
  }

  @action
  toggleSkipGeometry() {
    const data = this.nodeData;
    if (!data.query) {
      data.query = { skipGeometry: true };
    } else {
      data.query.skipGeometry = !data.query.skipGeometry;
      this.filterAfterPropertiesSelected();
    }
  }

  @action
  onPropertiesSelected(property: { id: string }[]) {
    this.nodeData.query!.properties = property.map((p) => p.id);
    this.filterAfterPropertiesSelected();
  }

  @action
  onOutputValuesSelected(options: { id: string }[]) {
    this.nodeData.dataTransform = {
      ...this.nodeData.dataTransform,
      valueProperties: options.map((option) => option.id),
    };
  }

  @action
  onKeyPropertySelected(property: { id: string } | null) {
    this.nodeData.dataTransform = {
      ...this.nodeData.dataTransform,
      keyProperty: property?.id,
    };
  }

  @action
  toggleCount(count: boolean) {
    this.nodeData.dataTransform = { ...this.nodeData.dataTransform, count };
  }

  @action
  useCoordinatesOnly() {
    this.nodeData.dataTransform = {
      ...this.nodeData.dataTransform,
      valueProperties: [COORDINATES_KEY],
      count: false,
    };
  }

  @action
  markAsOutputParameter() {
    this.args.changeset.dataProxy.isOutputParameter = true;
  }

  @action
  openPreview() {
    this.showPreviewModal = true;
  }

  @action
  closePreview() {
    this.showPreviewModal = false;
  }

  @action
  resetQuery() {
    const { limit, offset, skipGeometry } = this.nodeData.query ?? {};
    this.nodeData.query = {
      limit,
      offset,
      skipGeometry,
    };
  }

  filterAfterPropertiesSelected() {
    const currentProperties = [...(this.nodeData.query?.properties ?? [])];

    if (!this.nodeData.dataTransform) {
      this.nodeData.dataTransform = {
        keyProperty: undefined,
        valueProperties: [],
      };
    }

    if (currentProperties.length > 0) {
      if (
        this.nodeData.dataTransform.keyProperty &&
        !currentProperties.includes(this.nodeData.dataTransform.keyProperty)
      ) {
        this.nodeData.dataTransform.keyProperty = undefined;
      }

      if (!this.nodeData.query?.skipGeometry) {
        currentProperties.push(GEOMETRY_KEY);
      }

      // coordinates and numbers are derived from the whole feature, not from the selected properties
      this.nodeData.dataTransform.valueProperties =
        this.nodeData.dataTransform.valueProperties?.filter(
          (id: string) =>
            id.startsWith('__numeric__:') ||
            id === COORDINATES_KEY ||
            currentProperties.includes(id),
        ) || [];
    }
  }

  queryTask = task(
    { restartable: true },
    async (
      apiId: string,
      collectionId: string,
      query: NonNullable<Nodes['data']['query']>,
    ) => {
      await timeout(this.DEBOUNCE_MS);

      return this.ogcApiFeatures.fetchFeatures(
        apiId,
        collectionId,
        query,
        this.currentBaseUrl,
      );
    },
  );
}
