/**
 * The dashboard must name and draw an injury mark exactly as the tablet does:
 * a wrong side or body part would be a clinical error. Compares the copy in
 * src/lib/clinical with the tablet's own code.
 */
import { expect, it } from "vitest";
import { FIGURE_PATHS } from "@/lib/clinical/figure-paths";
import { describeInjuryCode, markPosition } from "@/lib/clinical/injury-locations";
import { FIGURE_PATHS as TABLET_PATHS } from "../../CasevacMobile/src/components/bodyChart/figurePaths";
import * as tablet from "../../CasevacMobile/src/services/evacuation/injuryLocations";

it("reads every spot on the body chart as the tablet does", () => {
  const marks = ["THR-F", "FTR-F", "HD-B", "XX-F", "not a mark"];
  for (const view of ["F", "B"] as const) {
    for (let x = 0; x < 500; x += 9) {
      for (let y = 0; y < 980; y += 9) marks.push(tablet.markAt(view, x, y));
    }
  }
  for (const mark of marks) {
    expect([mark, describeInjuryCode(mark), markPosition(mark)]).toEqual([
      mark,
      tablet.describeInjuryCode(mark),
      tablet.markPosition(mark),
    ]);
  }
  expect(describeInjuryCode("THR-F:390,556")).toBe("Right thigh, upper third (front)");
});

it("uses the same figure", () => {
  expect(FIGURE_PATHS).toEqual(TABLET_PATHS);
});
