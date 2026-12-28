import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MonitoringDonutChart } from "./MonitoringCharts";

const CIRCUMFERENCE = 2 * Math.PI * 78;

function renderDonut(values: number[]) {
  const segments = values.map((value, i) => ({ value, className: `stroke-seg-${i}` }));
  const { container } = render(<MonitoringDonutChart segments={segments} />);
  const circles = Array.from(container.querySelectorAll("circle"));
  const track = circles.find((c) => c.getAttribute("class")?.includes("stroke-muted"));
  const arcs = circles.filter((c) => c !== track);
  return { circles, track, arcs };
}

function arcLength(el: Element): number {
  return Number.parseFloat((el.getAttribute("stroke-dasharray") ?? "").split(" ")[0] ?? "NaN");
}

afterEach(cleanup);

describe("MonitoringDonutChart", () => {
  it.each([
    [[45, 0, 1], 46],
    [[99, 0, 1], 100],
  ])("draws no round caps and proportional arcs for small share %j", (values, total) => {
    const { arcs, circles } = renderDonut(values);
    expect(circles.some((c) => c.getAttribute("stroke-linecap") === "round")).toBe(false);
    expect(arcs).toHaveLength(2);
    expect(arcLength(arcs[0]!)).toBeCloseTo((values[0]! / total) * CIRCUMFERENCE, 5);
    expect(arcLength(arcs[1]!)).toBeCloseTo((1 / total) * CIRCUMFERENCE, 5);
  });

  it("renders a single 100% segment as a full closed ring", () => {
    const { arcs } = renderDonut([7]);
    expect(arcs).toHaveLength(1);
    expect(arcLength(arcs[0]!)).toBeCloseTo(CIRCUMFERENCE, 5);
    expect(Number(arcs[0]!.getAttribute("stroke-dashoffset"))).toBeCloseTo(0, 5);
    expect(arcs[0]!.getAttribute("stroke-linecap")).not.toBe("round");
  });

  it("renders 1% + 99% contiguously", () => {
    const { arcs } = renderDonut([1, 99]);
    expect(arcs).toHaveLength(2);
    expect(arcLength(arcs[0]!)).toBeCloseTo(CIRCUMFERENCE / 100, 5);
    expect(arcLength(arcs[1]!)).toBeCloseTo((99 / 100) * CIRCUMFERENCE, 5);
    expect(-Number(arcs[1]!.getAttribute("stroke-dashoffset"))).toBeCloseTo(CIRCUMFERENCE / 100, 5);
  });

  it("renders three segments with consecutive offsets summing to the circumference", () => {
    const { arcs } = renderDonut([2, 3, 5]);
    expect(arcs).toHaveLength(3);
    let expectedStart = 0;
    for (const arc of arcs) {
      expect(-Number(arc.getAttribute("stroke-dashoffset"))).toBeCloseTo(expectedStart, 5);
      expectedStart += arcLength(arc);
    }
    expect(expectedStart).toBeCloseTo(CIRCUMFERENCE, 5);
  });

  it.each([[[]], [[0, 0]], [[-5, 0]]])("renders only the track for %j", (values) => {
    const { circles, track, arcs } = renderDonut(values);
    expect(circles).toHaveLength(1);
    expect(track).toBeDefined();
    expect(arcs).toHaveLength(0);
  });

  it("does not draw zero-valued segments", () => {
    const { arcs } = renderDonut([3, 0, 1]);
    expect(arcs).toHaveLength(2);
    expect(arcs.some((a) => a.getAttribute("class")?.includes("stroke-seg-1"))).toBe(false);
  });
});
