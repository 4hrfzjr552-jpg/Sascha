import type { PantImage, PantItem } from "../types";

// Only real product photos go to Vinted. The fifth photo is the inventory bag.
// Previously generated variants remain stored but are no longer exported.
export function vintedListingPhotos(pant: Pick<PantItem, "images" | "fitpic" | "fitpicApproved" | "flatlays">): PantImage[] {
  return (pant.images || []).slice(0, 4);
}
