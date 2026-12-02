import { tracked } from '@glimmer/tracking';
import { Value } from '@sinclair/typebox/value';
import { task, timeout } from 'ember-concurrency';
import { deepTracked } from 'ember-deep-tracked';

type ModelLike = Record<any, any> & { save: () => Promise<ModelLike> };

export class TrackedChangeset<T extends ModelLike> {
  private readonly DEBOUNCE_MS = 250;

  @tracked changesetBeforeHash: bigint | null = null;
  @tracked _errors: Record<string, string> | null = null;
  @tracked isSaving = false;

  #dataProxy!: T;
  // The values the form started from (or last saved). Saving writes back only
  // what differs from it, so changes other parts of the app made to the record
  // meanwhile (e.g. scenario tags, rename propagation) are not overwritten.
  #baseline: Record<string, any> = {};
  model!: T;

  declare validator: (args: any) => true | any;

  get dataProxy() {
    return this.#dataProxy;
  }

  get isDirty() {
    if (!this.#dataProxy) {
      return false;
    }

    return this.changesetBeforeHash !== Value.Hash(this.#dataProxy);
  }

  constructor(model: T, validator: any) {
    this.validator = validator;

    this.model = model;

    this.#dataProxy = this.createChangeset(this.model!);
    this.#baseline = Value.Clone({ ...this.#dataProxy });

    this.changesetBeforeHash = Value.Hash({ ...this.dataProxy });

    return this;
  }

  protected createChangeset(record: T) {
    const attrData: any = {};

    for (const [attrKey] of (record.constructor as any).attributes) {
      attrData[attrKey] = record[attrKey];
    }

    return deepTracked(Value.Clone(attrData));
  }

  validate() {
    let hasError = false;
    this._errors = {};
    for (const [key, value] of Object.entries(this.dataProxy!)) {
      const msg = this.validator({
        key: key,
        newValue: value,
        oldValue: (this.model as any)[key],
        changes: {}, // TODO: implement changes
        content: this.dataProxy,
      });
      if (msg != true) {
        hasError = true;
        for (const error of msg) {
          if (typeof error === 'string') {
            this._errors = { ...this._errors, [key]: error };
          } else if (typeof error === 'object') {
            this._errors = { ...this._errors, [key]: error };
          } else {
            throw new Error('Unexpected return value from validation');
          }
        }
      }
    }
    return hasError;
  }

  get hasErrors() {
    return Object.keys(this._errors || {}).length > 0;
  }

  saveTask = task({ restartable: true }, async () => {
    this.isSaving = true;
    const hasError = this.validate();

    if (hasError) {
      this.isSaving = false;
      return;
    }

    if (!this.isDirty) {
      this.isSaving = false;
      return;
    }

    await timeout(this.DEBOUNCE_MS);

    if (!this.isDirty) {
      return;
    }

    await this.finalSaveTask.perform();
  });

  private finalSaveTask = task({ enqueue: true }, async () => {
    const values = Value.Clone({ ...this.#dataProxy }) as Record<string, any>;
    const model = this.model as Record<string, any>;
    for (const [key, value] of Object.entries(values)) {
      const before = this.#baseline[key];
      if (Value.Equal(value, before)) continue;
      model[key] =
        isPlainObject(value) && isPlainObject(before) && isPlainObject(model[key])
          ? mergeChangedKeys(model[key], before, value)
          : value;
    }

    await this.model!.save();
    this.#baseline = values;
    this.changesetBeforeHash = Value.Hash({ ...this.#dataProxy });

    this.isSaving = false;
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

// The record's current object with only the keys the form changed applied.
function mergeChangedKeys(
  current: Record<string, unknown>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) {
  const merged = { ...current };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (Value.Equal(after[key], before[key])) continue;
    if (after[key] === undefined) {
      delete merged[key];
    } else {
      merged[key] = after[key];
    }
  }
  return merged;
}
