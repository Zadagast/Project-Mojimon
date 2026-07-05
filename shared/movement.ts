import { PLAYER_SPEED } from "./constants";
import { collidesWithWorld } from "./collision";

export interface MovementVector {
  dx: number;
  dz: number;
  yaw: number;
}

/**
 * Computes a normalized movement direction and facing yaw from WASD-style
 * input axes and a camera yaw angle.
 * Returns {0,0,0} when there is no input.
 */
export function computeMovementDirection(inputX: number, inputZ: number, cameraYaw: number): MovementVector {
  const fwdX = Math.sin(cameraYaw);
  const fwdZ = Math.cos(cameraYaw);
  const rgtX = Math.cos(cameraYaw);
  const rgtZ = -Math.sin(cameraYaw);

  let dx = fwdX * inputZ + rgtX * inputX;
  let dz = fwdZ * inputZ + rgtZ * inputX;

  const length = Math.sqrt(dx * dx + dz * dz);
  let yaw = 0;
  if (length > 0) {
    dx /= length;
    dz /= length;
    yaw = Math.atan2(dx, dz);
  }

  return { dx, dz, yaw };
}

/**
 * Applies movement with sliding collision.
 * Returns the new position after attempting to move from (x, z) by
 * (dx, dz) * speed * dt, sliding along axes on collision.
 */
export function applySlidingMovement(
  x: number,
  z: number,
  dx: number,
  dz: number,
  dt: number,
  speed: number = PLAYER_SPEED
): { x: number; z: number } {
  const newX = x + dx * speed * dt;
  const newZ = z + dz * speed * dt;

  if (!collidesWithWorld(newX, newZ)) {
    return { x: newX, z: newZ };
  }
  // Try sliding along X
  if (!collidesWithWorld(newX, z)) {
    return { x: newX, z };
  }
  // Try sliding along Z
  if (!collidesWithWorld(x, newZ)) {
    return { x, z: newZ };
  }
  return { x, z };
}
