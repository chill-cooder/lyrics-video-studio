import { ease } from './artworkIntroVisuals';

/** Share of the intro at which the drop lands. */
export const IMPACT=.24;
/** Water state as a pure function of intro progress, so replay, pause and
 * scrubbing agree. `front` is how far the wave has travelled, in short edges;
 * `drop` runs 0..1 while the drop falls. */
export function rippleState(progress:number){
  const age=Math.max(0,progress-IMPACT);
  return {
    front:2.35*age,
    envelope:Math.min(1,age/.02)*(1-ease(.56,.76,progress)),
    drop:Math.max(0,Math.min(1,(progress-IMPACT+.11)/.11)),
  };
}
