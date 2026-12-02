import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { service } from '@ember/service';

import { NodeType } from 'hcu-urban-model-builder-backend';
import { decamelize, dasherize } from '@ember/string';
import type EventBus from 'hcu-urban-model-builder-client/services/event-bus';
import type FloatingToolbarDropdownManagerService from 'hcu-urban-model-builder-client/services/floating-toolbar-dropdown-manager';
import { NodeIconMap } from 'hcu-urban-model-builder-client/utils/node-icon-map';
import { customPrimitiveLabel } from 'hcu-urban-model-builder-client/utils/primitive-labels';

export interface FloatingToolbarPrimitivesModalSignature {
  // The arguments accepted by the component
  Args: {};
  // Any blocks yielded by the component
  Blocks: {
    default: [];
  };
  // The element to which `...attributes` is applied in the component template
  Element: null;
}

type NodeTypeConfig = {
  label: string;
  className: string;
  type: NodeType;
  icon: keyof typeof NodeIconMap | 'question-circle';
};

export default class FloatingToolbarPrimitivesModalComponent extends Component<FloatingToolbarPrimitivesModalSignature> {
  @service declare eventBus: EventBus;
  @service
  declare floatingToolbarDropdownManager: FloatingToolbarDropdownManagerService;

  readonly nodeGroups = [
    {
      name: 'common',
      nodeTypes: [
        NodeType.Variable,
        NodeType.Folder,
        NodeType.Converter,
        NodeType.OgcApiFeatures,
        NodeType.UdpSources,
        NodeType.SubModel,
      ],
    },
    {
      name: 'system-dynamics',
      nodeTypes: [NodeType.Stock, NodeType.Flow],
    },
    {
      name: 'agent-based-modelling',
      nodeTypes: [
        NodeType.State,
        NodeType.Transition,
        NodeType.Action,
        NodeType.Population,
        NodeType.Agent,
      ],
    },
  ];

  @action getNodeTypeConfig(nodeType: NodeType): NodeTypeConfig {
    const typeStr = NodeType[nodeType];

    return {
      label: customPrimitiveLabel(nodeType) ?? decamelize(typeStr),
      className: dasherize(typeStr),
      type: nodeType,
      icon: NodeIconMap[nodeType] || 'question-circle',
    };
  }

  @action
  toggleDropdown() {
    this.floatingToolbarDropdownManager.togglePin('primitivesModal');
  }

  @action onOpen() {
    this.floatingToolbarDropdownManager.onOpen('primitivesModal');
    return true;
  }

  @action onClose() {
    return !this.floatingToolbarDropdownManager.isPrimitivesDropdownPinned;
  }

  @action onNodeClick(config: NodeTypeConfig) {
    this.eventBus.emit('primitive-modal:create-clicked', config);
    this.floatingToolbarDropdownManager.dropdownInstances[
      'primitivesModal'
    ]?.actions.close();
  }

  @action removePinOnClose(dd: any) {
    if (
      dd.isOpen &&
      this.floatingToolbarDropdownManager.isPrimitivesDropdownPinned
    ) {
      this.floatingToolbarDropdownManager.isPrimitivesDropdownPinned = false;
    }
  }
}
