import Component from '@glimmer/component';
import { action } from '@ember/object';
import { service } from '@ember/service';
import { guidFor } from '@ember/object/internals';
import type IntlService from 'ember-intl/services/intl';
import { formatTimeStep } from 'hcu-urban-model-builder-client/utils/time-step';

export interface FloatingToolbarTimeStepSliderSignature {
  Args: {
    // Simulation times, one per result step.
    times: number[];
    // Step currently shown.
    index: number;
    // The model version's time units ("Hours", ...), shown after the time.
    timeUnits?: string | null;
    label: string;
    onChange: (index: number) => void;
  };
  Element: HTMLDivElement;
}

/**
 * Range input moving through a result one time step at a time (arrow keys
 * move one step), labelled with the step's simulation time.
 */
export default class FloatingToolbarTimeStepSliderComponent extends Component<FloatingToolbarTimeStepSliderSignature> {
  @service declare intl: IntlService;

  inputId = `${guidFor(this)}-time-step`;

  get lastIndex() {
    return Math.max(0, this.args.times.length - 1);
  }

  get index() {
    return Math.min(Math.max(0, this.args.index), this.lastIndex);
  }

  get valueText() {
    return formatTimeStep(
      this.intl,
      this.args.times,
      this.index,
      this.args.timeUnits,
    );
  }

  @action
  change(event: Event) {
    const index = Number((event.target as HTMLInputElement).value);
    if (Number.isInteger(index) && index !== this.index) {
      this.args.onChange(index);
    }
  }
}
