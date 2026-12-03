import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { guidFor } from '@ember/object/internals';
import {
  agentLabel,
  TRACK_COLORS,
  type AgentGroup,
} from 'hcu-urban-model-builder-client/utils/scatter-points';

// Chips a group lists at once; more are reached through the search.
const MAX_LISTED_AGENTS = 120;

export interface FloatingToolbarAgentTrackerSignature {
  Args: {
    // Agents of the shown result, per population.
    groups: AgentGroup[];
    // Keys of the tracked agents, in the order that assigns their colours.
    tracked: string[];
    onlyTracked: boolean;
    trails: boolean;
    onToggle: (key: string) => void;
    onClear: () => void;
    onToggleOnly: () => void;
    onToggleTrails: () => void;
  };
  Element: HTMLDivElement;
}

/**
 * Picks agents to highlight in the scatter chart/map: tracked agents get a
 * colour, a label and the trail of their positions up to the shown step.
 */
export default class FloatingToolbarAgentTrackerComponent extends Component<FloatingToolbarAgentTrackerSignature> {
  @tracked isPickerOpen = false;
  @tracked query = '';

  // The live panel and the stored results can each show a tracker.
  idPrefix = guidFor(this);

  get hasAgents() {
    return this.args.groups.some((group) => group.agents.length > 0);
  }

  // Tracked agents of this result with the colour the chart and map use.
  get trackedChips() {
    const agents = new Map(
      this.args.groups.flatMap((group) =>
        group.agents.map((agent) => [agent.key, agent] as const),
      ),
    );
    return this.args.tracked.flatMap((key, index) => {
      const agent = agents.get(key);
      return agent
        ? [
            {
              key,
              label: agentLabel(agent),
              color: TRACK_COLORS[index % TRACK_COLORS.length]!,
            },
          ]
        : [];
    });
  }

  get groups() {
    const query = this.query.trim().toLowerCase();
    const tracked = new Set(this.args.tracked);
    return this.args.groups.map((group) => {
      const matches = group.agents.filter(
        (agent) =>
          !query ||
          agent.name.toLowerCase().includes(query) ||
          String(agent.number) === query,
      );
      return {
        name: group.populationName,
        agents: matches.slice(0, MAX_LISTED_AGENTS).map((agent) => ({
          key: agent.key,
          number: agent.number,
          name: agent.name,
          isTracked: tracked.has(agent.key),
        })),
        moreCount: Math.max(0, matches.length - MAX_LISTED_AGENTS),
      };
    });
  }

  get hasTracked() {
    return this.trackedChips.length > 0;
  }

  @action
  togglePicker() {
    this.isPickerOpen = !this.isPickerOpen;
  }

  @action
  search(event: Event) {
    this.query = (event.target as HTMLInputElement).value;
  }
}
