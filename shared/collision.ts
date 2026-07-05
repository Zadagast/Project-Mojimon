import { WORLD_BOUNDARY, COLLISION_RADIUS } from "./constants";

export function isCellSolid(gx: number, gz: number): boolean {
  // Fountain (7x7 center: gx and gz from -3 to 3)
  if (gx >= -3 && gx <= 3 && gz >= -3 && gz <= 3) {
    return true;
  }

  // NE Building (center 14, 14)
  if (gx >= 11 && gx <= 17 && gz >= 11 && gz <= 17) {
    if (gx === 14 && gz === 11) return false; // Doorway on South side
    if (gx >= 12 && gx <= 16 && gz >= 12 && gz <= 16) return false; // Interior
    return true; // Wall
  }

  // NW Building (center -14, 14)
  if (gx >= -17 && gx <= -11 && gz >= 11 && gz <= 17) {
    if (gx === -14 && gz === 11) return false; // Doorway on South side
    if (gx >= -16 && gx <= -12 && gz >= 12 && gz <= 16) return false; // Interior
    return true; // Wall
  }

  // SE Building (center 14, -14)
  if (gx >= 11 && gx <= 17 && gz >= -17 && gz <= -11) {
    if (gx === 14 && gz === -11) return false; // Doorway on North side
    if (gx >= 12 && gx <= 16 && gz >= -16 && gz <= -12) return false; // Interior
    return true; // Wall
  }

  // SW Building (center -14, -14)
  if (gx >= -17 && gx <= -11 && gz >= -17 && gz <= -11) {
    if (gx === -14 && gz === -11) return false; // Doorway on North side
    if (gx >= -16 && gx <= -12 && gz >= -16 && gz <= -12) return false; // Interior
    return true; // Wall
  }

  return false;
}

export function collidesWithWorld(px: number, pz: number): boolean {
  if (px < -WORLD_BOUNDARY || px > WORLD_BOUNDARY || pz < -WORLD_BOUNDARY || pz > WORLD_BOUNDARY) {
    return true;
  }

  const cellX = Math.floor(px);
  const cellZ = Math.floor(pz);

  for (let gx = cellX - 1; gx <= cellX + 1; gx++) {
    for (let gz = cellZ - 1; gz <= cellZ + 1; gz++) {
      if (isCellSolid(gx, gz)) {
        const cx = Math.max(gx, Math.min(px, gx + 1));
        const cz = Math.max(gz, Math.min(pz, gz + 1));
        const dx = px - cx;
        const dz = pz - cz;
        if (dx * dx + dz * dz < COLLISION_RADIUS * COLLISION_RADIUS) {
          return true;
        }
      }
    }
  }
  return false;
}
