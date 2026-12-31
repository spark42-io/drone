/**
 * How far the map leans. 0 looks straight down, 90 would look at the horizon.
 *
 * A leaning view is good for seeing hills up close and bad for finding your way
 * from far off, so the map straightens up as you zoom out and leans again as you
 * come back.
 */

/** Past this the horizon enters the view. */
export const MAX_TILT = 68;

/** Steepest lean allowed at a distance, where `closeM` is the distance that shows the whole plan. */
export function tiltLimit(rangeM: number, closeM: number): number {
  const near = Math.min(closeM, 1_500_000) * 1.2;
  const far = near * 2.4;
  const t = Math.min(1, Math.max(0, Math.log(rangeM / near) / Math.log(far / near)));
  return MAX_TILT * (1 - t * t * (3 - 2 * t));
}

/** The lean after zooming, given the lean now and the one the user last chose. */
export function tiltAfterZoom(nowDeg: number, chosenDeg: number, fromM: number, toM: number, closeM: number): number {
  const limit = tiltLimit(toM, closeM);
  return toM >= fromM ? Math.min(nowDeg, limit) : Math.max(nowDeg, Math.min(chosenDeg, limit));
}
