import type { EChartsOption } from "echarts";
import { LineChart } from "echarts/charts";
import {
  AriaComponent,
  GridComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { init, use as registerCharts } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

registerCharts([
  LineChart,
  GridComponent,
  TitleComponent,
  TooltipComponent,
  AriaComponent,
  SVGRenderer,
]);

/** Shared options for exported (non-interactive) chart renders. */
export interface CrpRenderOptions {
  width: number;
  height: number;
  title: string;
  subtitle: string;
}

/** ECharts types allow an array of axes; our options always carry a single axis object. */
function singleAxis<T>(axis: T | T[]): T {
  return Array.isArray(axis) ? axis[0] : axis;
}

/** Render the shared ECharts options to an SVG string without a browser. */
export function renderCrpSvg(
  option: EChartsOption,
  opts: CrpRenderOptions,
): string {
  const chart = init(null, null, {
    renderer: "svg",
    ssr: true,
    width: opts.width,
    height: opts.height,
  });
  try {
    chart.setOption({
      ...option,
      animation: false,
      backgroundColor: "#ffffff",
      color: ["#0066cc"],
      textStyle: { fontFamily: "sans-serif", color: "#151515" },
      title: {
        text: opts.title,
        subtext: opts.subtitle,
        left: 24,
        top: 16,
        textStyle: { color: "#151515", fontSize: 18 },
        subtextStyle: { color: "#4f5255", fontSize: 12, lineHeight: 18 },
      },
      grid: { left: 100, right: 32, top: 110, bottom: 65 },
      tooltip: { show: false },
      aria: { enabled: false },
      xAxis: {
        ...singleAxis(option.xAxis),
        nameTextStyle: { color: "#151515" },
        axisLabel: { color: "#151515" },
      },
      yAxis: {
        ...singleAxis(option.yAxis),
        splitLine: { show: true, lineStyle: { color: "#e0e0e0" } },
      },
    });
    return chart.renderToSVGString();
  } finally {
    chart.dispose();
  }
}
