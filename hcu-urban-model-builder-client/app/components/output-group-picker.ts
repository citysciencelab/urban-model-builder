import { action } from '@ember/object';
import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';

// A named selection of output variables, saved with the model version - the
// output counterpart of a scenario preset.
export type OutputGroup = {
  id: string;
  name: string;
  variables: string[];
};

interface OutputGroupPickerSignature {
  Args: {
    groups: OutputGroup[];
    // The variables the target (a result, the overview chart) offers.
    available: string[];
    // The variables currently selected there.
    selected: string[];
    canSave: boolean;
    onApply: (group: OutputGroup) => void;
    // Resolves once saved; rejects (or resolves false) to keep the form open.
    onSave: (name: string, variables: string[]) => Promise<boolean | void>;
    onDelete: (group: OutputGroup) => Promise<void> | void;
  };
  Element: HTMLDivElement;
}

export default class OutputGroupPickerComponent extends Component<OutputGroupPickerSignature> {
  @tracked isNaming = false;
  @tracked name = '';
  @tracked isBusy = false;

  // The group the current selection is exactly (as far as the target offers
  // its variables), so the picker shows which group is in effect.
  get activeGroup(): OutputGroup | null {
    const selected = new Set(this.args.selected);
    if (!selected.size) return null;
    const available = new Set(this.args.available);
    return (
      this.args.groups.find((group) => {
        const offered = group.variables.filter((name) => available.has(name));
        return (
          offered.length === selected.size &&
          offered.every((name) => selected.has(name))
        );
      }) ?? null
    );
  }

  get trimmedName() {
    return this.name.trim();
  }

  @action matchCount(group: OutputGroup) {
    const available = new Set(this.args.available);
    return group.variables.filter((name) => available.has(name)).length;
  }

  @action selectGroup(event: Event) {
    const id = (event.target as HTMLSelectElement).value;
    const group = this.args.groups.find((candidate) => candidate.id === id);
    if (group) this.args.onApply(group);
  }

  @action toggleNaming() {
    this.isNaming = !this.isNaming;
    this.name = this.isNaming ? (this.activeGroup?.name ?? '') : '';
  }

  @action updateName(event: Event) {
    this.name = (event.target as HTMLInputElement).value;
  }

  @action focusElement(element: HTMLElement) {
    element.focus();
    if (element instanceof HTMLInputElement) element.select();
  }

  // Escape closes the form only, not the dialog around it.
  @action handleKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    event.preventDefault();
    this.isNaming = false;
  }

  @action async save(event: Event) {
    event.preventDefault();
    const name = this.trimmedName;
    if (!name || this.isBusy || !this.args.selected.length) return;
    this.isBusy = true;
    try {
      const saved = await this.args.onSave(name, [...this.args.selected]);
      if (saved !== false && !this.isDestroying && !this.isDestroyed) {
        this.isNaming = false;
        this.name = '';
      }
    } catch (error) {
      console.error('Failed to save the output group', error);
    } finally {
      if (!this.isDestroying && !this.isDestroyed) this.isBusy = false;
    }
  }

  @action async deleteActive() {
    const group = this.activeGroup;
    if (group) await this.args.onDelete(group);
  }
}
