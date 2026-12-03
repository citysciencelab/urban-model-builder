import { NodeType } from 'hcu-urban-model-builder-backend';

// Display names that differ from the node type's internal enum name. They are
// shown as written, without the usual decamelize/titleize formatting.
const PRIMITIVE_LABELS: Partial<Record<NodeType, string>> = {
  [NodeType.OgcApiFeatures]: 'OAF/ WFS',
};

export function customPrimitiveLabel(type: NodeType) {
  return PRIMITIVE_LABELS[type] ?? null;
}
