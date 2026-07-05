// Pure, framework-independent world/movement logic for the game room.
// Extracted from GameRoom so it can be unit-tested without the Colyseus runtime.

export const WORLD_BOUNDARY = 27.8;
export const PLAYER_RADIUS = 0.25;
export const PLAYER_SPEED = 6.0; // Authoritative speed limit (units per second)

/**
 * Returns true if the integer grid cell (gx, gz) is occupied by solid geometry
 * (the central fountain or one of the four corner buildings' walls).
 */
export function isCellSolid(gx: number, gz: number): boolean {
  // 1. Fountain (7x7 center: gx and gz from -3 to 3)
  if (gx >= -3 && gx <= 3 && gz >= -3 && gz <= 3) {
    return true;
  }

  // 2. NE Building (center 14, 14)
  if (gx >= 11 && gx <= 17 && gz >= 11 && gz <= 17) {
    if (gx === 14 && gz === 11) return false; // Doorway on South side
    if (gx >= 12 && gx <= 16 && gz >= 12 && gz <= 16) return false; // Interior
    return true; // Wall
  }

  // 3. NW Building (center -14, 14)
  if (gx >= -17 && gx <= -11 && gz >= 11 && gz <= 17) {
    if (gx === -14 && gz === 11) return false; // Doorway on South side
    if (gx >= -16 && gx <= -12 && gz >= 12 && gz <= 16) return false; // Interior
    return true; // Wall
  }

  // 4. SE Building (center 14, -14)
  if (gx >= 11 && gx <= 17 && gz >= -17 && gz <= -11) {
    if (gx === 14 && gz === -11) return false; // Doorway on North side
    if (gx >= 12 && gx <= 16 && gz >= -16 && gz <= -12) return false; // Interior
    return true; // Wall
  }

  // 5. SW Building (center -14, -14)
  if (gx >= -17 && gx <= -11 && gz >= -17 && gz <= -11) {
    if (gx === -14 && gz === -11) return false; // Doorway on North side
    if (gx >= -16 && gx <= -12 && gz >= -16 && gz <= -12) return false; // Interior
    return true; // Wall
  }

  return false;
}

/**
 * Returns true if a player of radius PLAYER_RADIUS centred at (px, pz) collides
 * with the world boundary or any solid cell in the surrounding 3x3 grid.
 */
export function collidesWithWorld(px: number, pz: number): boolean {
  if (px < -WORLD_BOUNDARY || px > WORLD_BOUNDARY || pz < -WORLD_BOUNDARY || pz > WORLD_BOUNDARY) {
    return true;
  }

  const cellX = Math.floor(px);
  const cellZ = Math.floor(pz);
  const radius = PLAYER_RADIUS;

  for (let gx = cellX - 1; gx <= cellX + 1; gx++) {
    for (let gz = cellZ - 1; gz <= cellZ + 1; gz++) {
      if (isCellSolid(gx, gz)) {
        const cx = Math.max(gx, Math.min(px, gx + 1));
        const cz = Math.max(gz, Math.min(pz, gz + 1));
        const dx = px - cx;
        const dz = pz - cz;
        if (dx * dx + dz * dz < radius * radius) {
          return true;
        }
      }
    }
  }
  return false;
}

export interface MovementState {
  x: number;
  z: number;
  yaw: number;
  inputX: number;
  inputZ: number;
  cameraYaw: number;
}

/**
 * Computes the next authoritative position and facing for a player given its
 * current state and the elapsed time in seconds. Applies input clamping via the
 * caller, camera-relative movement, diagonal normalisation and sliding collision.
 * Returns the new x, z and yaw. Does not mutate the input.
 */
export function computeMovement(state: MovementState, dtSec: number): { x: number; z: number; yaw: number } {
  // Forward direction: (sin(yaw), cos(yaw)); Right direction: (cos(yaw), -sin(yaw))
  const fwdX = Math.sin(state.cameraYaw);
  const fwdZ = Math.cos(state.cameraYaw);
  const rgtX = Math.cos(state.cameraYaw);
  const rgtZ = -Math.sin(state.cameraYaw);

  // Total vector based on WASD input
  let dx = fwdX * state.inputZ + rgtX * state.inputX;
  let dz = fwdZ * state.inputZ + rgtZ * state.inputX;

  let yaw = state.yaw;

  // Normalize movement direction to prevent diagonal speed boosting
  const length = Math.sqrt(dx * dx + dz * dz);
  if (length > 0) {
    dx /= length;
    dz /= length;

    // Face the direction of movement
    yaw = Math.atan2(dx, dz);
  }

  // Update positions authoritatively with sliding collision
  const newX = state.x + dx * PLAYER_SPEED * dtSec;
  const newZ = state.z + dz * PLAYER_SPEED * dtSec;

  let x = state.x;
  let z = state.z;

  if (!collidesWithWorld(newX, newZ)) {
    x = newX;
    z = newZ;
  } else {
    // Try sliding along X
    if (!collidesWithWorld(newX, state.z)) {
      x = newX;
    }
    // Try sliding along Z
    else if (!collidesWithWorld(state.x, newZ)) {
      z = newZ;
    }
  }

  return { x, z, yaw };
}
