import { cached } from '@ember-data/tracking';
import { action, get } from '@ember/object';
import { service } from '@ember/service';
import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { TrackedAsyncData } from 'ember-async-data';
import { task, timeout } from 'ember-concurrency';
import type Node from 'hcu-urban-model-builder-client/models/node';
import type OgcApiFeaturesService from 'hcu-urban-model-builder-client/services/ogc-api-features';
import type { TrackedChangeset } from 'hcu-urban-model-builder-client/utils/tracked-changeset';
import type IntlService from 'ember-intl/services/intl';
import {
  COORDINATES_KEY,
  GEOMETRY_KEY,
  transformFeatures,
  numericFeatureValues,
  type Nodes,
} from 'hcu-urban-model-builder-backend';

export interface NodeFormFieldsOgcApiFeaturesSignature {
  // The arguments accepted by the component
  Args: {
    changeset: TrackedChangeset<Node>;
  };
  // Any blocks yielded by the component
  Blocks: {
    default: [];
  };
  // The element to which `...attributes` is applied in the component template
  Element: null;
}

export default class NodeFormFieldsOgcApiFeaturesComponent extends Component<NodeFormFieldsOgcApiFeaturesSignature> {
  readonly DEBOUNCE_MS = 250;

  @service declare ogcApiFeatures: OgcApiFeaturesService;
  @service declare intl: IntlService;

  @tracked showPreviewModal = false;
  @tracked jsonPointer = '';
  @tracked jsonPointerValue = '';
  @tracked sourceUrl = this.nodeData.apiId ?? '';

  get nodeData() {
    return this.args.changeset.dataProxy.data;
  }

  @cached
  get numericOutputFeatures() {
    const { apiId, collectionId, query } = this.nodeData;
    return new TrackedAsyncData(apiId && collectionId
      ? this.ogcApiFeatures.fetchFeatures(apiId, collectionId, {
          ...query, skipGeometry: false, properties: [],
        })
      : Promise.resolve(null));
  }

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
      ? [{ id: COORDINATES_KEY, title: this.intl.t('components.ogc_api.coordinates_output') }]
      : [];

    const attributes = this.filterBySelectedProperties(this.propertiesSchema.value ?? [])
      .map(({ id, title }: { id: string; title?: string }) => ({ id, title: title ?? id }));
    if (!this.nodeData.query?.skipGeometry) {
      attributes.push({ id: GEOMETRY_KEY, title: 'Geometry' });
    }

    const paths = new Set<string>();
    for (const feature of this.numericOutputFeatures.value?.features ?? []) {
      Object.keys(numericFeatureValues(feature)).forEach((path) => paths.add(path));
    }
    const numbers = [...paths].sort().map((path) => ({ id: `__numeric__:${path}`, title: path }));

    return [
      { groupName: this.intl.t('components.ogc_api.value_groups.coordinates'), options: coordinates },
      { groupName: this.intl.t('components.ogc_api.value_groups.attributes'), options: attributes },
      { groupName: this.intl.t('components.ogc_api.value_groups.numbers'), options: numbers },
    ].filter((group) => group.options.length > 0);
  }

  get selectedOutputValues() {
    const ids = this.nodeData.dataTransform?.valueProperties ?? [];
    return this.outputValueGroups
      .flatMap((group) => group.options)
      .filter((option) => ids.includes(option.id));
  }

  @action
  onOutputValuesSelected(options: { id: string }[]) {
    this.nodeData.dataTransform = {
      ...this.nodeData.dataTransform,
      valueProperties: options.map((option) => option.id),
    };
  }

  get hasOutputValues() {
    return (this.nodeData.dataTransform?.valueProperties?.length ?? 0) > 0;
  }

  get keyOptions() {
    return this.filterBySelectedProperties(this.propertiesSchema.value ?? []).filter(
      (property: { type: string }) => property.type === 'string' || property.type === 'integer',
    );
  }

  get selectedKeyProperty() {
    const keyProperty = this.nodeData.dataTransform?.keyProperty;
    return this.keyOptions.find((property: { id: string }) => property.id === keyProperty) ?? null;
  }

  @action
  onKeyPropertySelected(property: { id: string } | null) {
    this.nodeData.dataTransform = {
      ...this.nodeData.dataTransform,
      keyProperty: property?.id,
    };
  }

  private filterBySelectedProperties(properties: any[]) {
    const selected = this.nodeData.query?.properties;
    return selected?.length
      ? properties.filter((property) => selected.includes(property.id))
      : [...properties];
  }

  @action
  toggleCount(count: boolean) {
    this.nodeData.dataTransform = { ...this.nodeData.dataTransform, count };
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
      return !(geometry!.type === 'MultiPoint' && geometry!.coordinates?.length === 1);
    });
    if (nonPoints.length === 0) {
      return null;
    }
    return {
      count: nonPoints.length,
      total: features.length,
      types: [...new Set(nonPoints.map(({ geometry }) => geometry!.type))].join(', '),
    };
  }

  // The simulation results only draw a node as points when its value is a
  // plain list (or keyed map) of [x, y] pairs.
  get isCoordinatesOnlyOutput() {
    const { valueProperties, count } = this.nodeData.dataTransform ?? {};
    return !count && valueProperties?.length === 1 && valueProperties[0] === COORDINATES_KEY;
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

  set nodeData(data: Nodes['data']) {
    this.args.changeset.dataProxy.data = data;
  }

  @cached
  get availableCollections() {
    const apiId = this.nodeData.apiId;

    const fetch = async () => {
      if (!apiId) {
        return null;
      }

      return this.ogcApiFeatures.getAvailableCollections(apiId);
    };
    return new TrackedAsyncData(fetch());
  }

  // Detected once the collections are loaded, so it needs no extra request.
  @cached
  get sourceKind() {
    const apiId = this.nodeData.apiId;
    return new TrackedAsyncData(
      apiId && this.availableCollections.isResolved
        ? this.ogcApiFeatures.getServiceKind(apiId)
        : Promise.resolve(null),
    );
  }

  get sourceError() {
    if (!this.availableCollections.isRejected) {
      return null;
    }
    const error = this.availableCollections.error as Error | undefined;
    return error?.message ?? String(error);
  }

  get selectedCollection() {
    return (
      this.availableCollections.value?.find(
        (collection) => collection.id === this.nodeData.collectionId,
      ) ?? null
    );
  }

  @cached
  get isCollectionSelectDisabled() {
    return !(this.nodeData.apiId && this.availableCollections.isResolved);
  }

  @cached
  get propertiesSchema() {
    const apiId = this.nodeData.apiId;
    const collectionId = this.nodeData.collectionId;

    const fetch = async () => {
      if (!apiId || !collectionId) {
        return null;
      }

      const properties = await this.ogcApiFeatures.getPropertiesSchema(
        apiId,
        collectionId,
      );

      return Object.entries(properties).map(([id, property]) => ({
        id: id,
        ...property,
      }));
    };
    return new TrackedAsyncData(fetch());
  }

  get selectedProperties() {
    if (!this.propertiesSchema.value) {
      return [];
    }
    return (
      this.nodeData.query?.['properties']?.map((id: string) =>
        this.propertiesSchema.value!.find((property) => property.id === id),
      ) ?? []
    );
  }

  @cached
  get currentQueryResult() {
    const fetch = async () => {
      const apiId = this.nodeData.apiId;
      const collectionId = this.nodeData.collectionId;
      const query = this.nodeData.query;

      if (!apiId || !collectionId || !query) {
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

  @action
  onSourceUrlChanged(value: string) {
    this.sourceUrl = value;
  }

  @action
  loadSource() {
    const sourceUrl = this.sourceUrl.trim();
    if (!sourceUrl || sourceUrl === this.nodeData.apiId) {
      return;
    }
    this.nodeData.apiId = sourceUrl;
    this.nodeData.sourceUrl = sourceUrl;
    this.nodeData.dataTransform = {};
    delete this.nodeData.collectionId;
    this.nodeData = {
      ...this.nodeData,
    };
    this.resetQuery();
  }

  @action
  onCollectionSelected(collection: { id: string }) {
    this.nodeData.collectionId = collection.id;
    this.nodeData.dataTransform = {};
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
    if (currentProperties.length > 0) {
      if (
        this.nodeData.dataTransform?.keyProperty &&
        !currentProperties.includes(this.nodeData.dataTransform.keyProperty)
      ) {
        this.nodeData.dataTransform!.keyProperty = undefined;
      }

      if (!this.nodeData.query?.skipGeometry) {
        currentProperties.push(GEOMETRY_KEY);
      }

      this.nodeData.dataTransform!.valueProperties =
        this.nodeData.dataTransform!.valueProperties?.filter((id: string) =>
          id.startsWith('__numeric__:') ||
          id === COORDINATES_KEY ||
          currentProperties.includes(id),
        ) || [];
    }
  }

  queryTask = task(
    { restartable: true },
    async (apiId: string, collectionId: string, query: any) => {
      await timeout(this.DEBOUNCE_MS);

      return this.ogcApiFeatures.fetchFeatures(apiId, collectionId, query);
    },
  );
}
