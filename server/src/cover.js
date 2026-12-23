/**
 * The photo that stands for a listing on its card: the first one a buyer would want to see.
 *
 * Photos are ranked by what they show (a three-quarter view of the whole item beats a close-up of a plate or a spec sheet),
 * and a photo flagged unusable is only picked when nothing else exists. Ties go to the larger picture, then to the one the
 * seller uploaded first. Works on the `images` array stored in the listing record: [{ file, shot_type, usable, width, height }].
 */

const PREFERRED = [
  "front_three_quarter", // the whole item at an angle: what a product page leads with
  "front",
  "screen_on", // a laptop or phone that is on looks better than one that is shut
  "left_side",
  "right_side",
  "rear_three_quarter",
  "top",
  "interior",
  "rear",
  "accessories",
  "wheels_tyres",
  "engine",
  "dashboard_odometer",
  "ports_and_sides",
  "damage_closeup",
  "detail",
  "other",
  "label_or_plate",
  "document", // paperwork is the last thing that should represent an item
];

const rank = (shot) => {
  const i = PREFERRED.indexOf(shot);
  return i === -1 ? PREFERRED.indexOf("other") : i;
};

/** File name (e.g. "2.jpg") of the best photo, or null when the listing has none. */
export function pickCover(images) {
  const list = (Array.isArray(images) ? images : []).filter((im) => im?.file);
  if (!list.length) return null;
  const best = [...list].sort(
    (a, b) =>
      Number(b.usable !== false) - Number(a.usable !== false) ||
      rank(a.shot_type) - rank(b.shot_type) ||
      (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0) ||
      (a.index ?? 0) - (b.index ?? 0),
  )[0];
  return best.file;
}
