import Component from '@glimmer/component';
import { action } from '@ember/object';
import type { TrackedChangeset } from 'hcu-urban-model-builder-client/utils/tracked-changeset';
import type Node from 'hcu-urban-model-builder-client/models/node';
import {
  agentNamesOf,
  withAgentName,
  withPastedAgentNames,
} from 'hcu-urban-model-builder-client/utils/agent-names';

// More rows than this would make the sidebar unusable; larger populations can
// still name their first agents.
export const MAX_AGENT_NAME_ROWS = 500;

export interface NodeFormFieldsAgentNamesSignature {
  Args: {
    changeset: TrackedChangeset<Node>;
    disabled?: boolean;
  };
  Element: HTMLElement;
}

/**
 * One name field per agent of a population (agent n = `Index()` n). Names
 * label and track agents in the scatter chart and map; pasting several lines
 * fills consecutive agents.
 */
export default class NodeFormFieldsAgentNamesComponent extends Component<NodeFormFieldsAgentNamesSignature> {
  get data() {
    return this.args.changeset.dataProxy.data as Record<string, unknown>;
  }

  get names() {
    return agentNamesOf(this.data);
  }

  get populationSize() {
    const size = Math.floor(Number(this.data['populationSize']));
    return Number.isFinite(size) && size > 0 ? size : 0;
  }

  get rowCount() {
    return Math.min(this.populationSize, MAX_AGENT_NAME_ROWS);
  }

  get isTruncated() {
    return this.populationSize > MAX_AGENT_NAME_ROWS;
  }

  get rows() {
    const names = this.names;
    return Array.from({ length: this.rowCount }, (_, index) => ({
      number: index + 1,
      name: names[index] ?? '',
    }));
  }

  get namedCount() {
    return this.names.slice(0, this.populationSize).filter(Boolean).length;
  }

  // Names kept for agents beyond the current population size (e.g. after
  // shrinking it); they apply again if the population grows.
  get hiddenNamedCount() {
    return this.names.slice(this.populationSize).filter(Boolean).length;
  }

  @action
  changeName(number: number, event: Event) {
    const input = event.target as HTMLInputElement;
    this.store(withAgentName(this.names, number, input.value));
  }

  @action
  pasteNames(number: number, event: ClipboardEvent) {
    const text = event.clipboardData?.getData('text') ?? '';
    const lines = text.replace(/\r/g, '').split('\n');
    while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
    if (lines.length < 2) return; // a single name pastes like typing
    event.preventDefault();
    this.store(withPastedAgentNames(this.names, number, lines, this.rowCount));
  }

  @action
  clearNames() {
    this.store([]);
  }

  private store(names: string[]) {
    const data: Record<string, unknown> = { ...this.data };
    if (names.length) data['agentNames'] = names;
    else delete data['agentNames'];
    this.args.changeset.dataProxy.data = data as Node['data'];
  }
}
