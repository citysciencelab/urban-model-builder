import { action } from '@ember/object';
import Component from '@glimmer/component';
import * as echarts from 'echarts';
import {
  buildPieOption,
  type PieSlice,
} from 'hcu-urban-model-builder-client/utils/chart-editor-option';

interface ChartPiePopoverSignature {
  Args: {
    // Viewport position of the click or tap it belongs to.
    x: number;
    y: number;
    title: string;
    slices: PieSlice[];
    // Lines left out for being at or below zero at that time step.
    omitted: number;
    onOpen: () => void;
    // Gets the pointerdown that landed outside, if one closed it.
    onClose: (event?: Event) => void;
  };
  Element: HTMLDivElement;
}

// Distance kept from the pointer and from the viewport's edges.
const OFFSET = 12;
const MARGIN = 8;

// A small pie chart of every drawn line at one time step, shown next to where
// the chart was clicked. Clicking it opens the pie chart in the full-size
// view; a pointerdown anywhere else or Escape closes it.
export default class ChartPiePopoverComponent extends Component<ChartPiePopoverSignature> {
  private popoverElement?: HTMLElement;
  private chart?: echarts.ECharts;

  @action setup(element: HTMLElement) {
    this.popoverElement = element;
    this.position();
    element.focus({ preventScroll: true });
    // Capture phase, so it also sees pointerdowns the chart or the dialog
    // handle themselves.
    document.addEventListener(
      'pointerdown',
      this.handleDocumentPointerDown,
      true,
    );
    document.addEventListener('keydown', this.handleDocumentKeydown, true);
  }

  @action teardown() {
    document.removeEventListener(
      'pointerdown',
      this.handleDocumentPointerDown,
      true,
    );
    document.removeEventListener('keydown', this.handleDocumentKeydown, true);
    this.chart?.dispose();
    this.chart = undefined;
    this.popoverElement = undefined;
  }

  // Next to the pointer, flipped to its other side where it would leave the
  // viewport.
  @action position() {
    const element = this.popoverElement;
    if (!element) return;
    const { offsetWidth: width, offsetHeight: height } = element;
    let left = this.args.x + OFFSET;
    if (left + width > window.innerWidth - MARGIN) {
      left = this.args.x - OFFSET - width;
    }
    let top = this.args.y + OFFSET;
    if (top + height > window.innerHeight - MARGIN) {
      top = this.args.y - OFFSET - height;
    }
    element.style.left = `${Math.max(MARGIN, left)}px`;
    element.style.top = `${Math.max(MARGIN, top)}px`;
  }

  @action drawChart(element: HTMLElement) {
    this.chart?.dispose();
    this.chart = echarts.init(element);
    this.chart.setOption(buildPieOption(this.args.slices, 'small'));
  }

  @action updateChart() {
    this.chart?.setOption(buildPieOption(this.args.slices, 'small'), {
      notMerge: true,
    });
    this.position();
  }

  @action handleKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    this.args.onOpen();
  }

  private handleDocumentPointerDown = (event: PointerEvent) => {
    const target = event.target as Node | null;
    if (target && this.popoverElement?.contains(target)) return;
    this.args.onClose(event);
  };

  private handleDocumentKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    // Only the popover closes, not the dialog it sits in.
    event.stopPropagation();
    event.preventDefault();
    this.args.onClose();
  };

  willDestroy() {
    super.willDestroy();
    this.teardown();
  }
}
