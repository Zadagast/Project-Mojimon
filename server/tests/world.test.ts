import {
  isCellSolid,
  collidesWithWorld,
  computeMovement,
  WORLD_BOUNDARY,
  PLAYER_SPEED,
  MovementState,
} from "../src/rooms/world";

describe("isCellSolid", () => {
  it("marks the 7x7 central fountain as solid", () => {
    expect(isCellSolid(0, 0)).toBe(true);
    expect(isCellSolid(-3, -3)).toBe(true);
    expect(isCellSolid(3, 3)).toBe(true);
    expect(isCellSolid(3, -3)).toBe(true);
  });

  it("treats open ground far from any structure as empty", () => {
    expect(isCellSolid(4, 0)).toBe(false);
    expect(isCellSolid(0, 8)).toBe(false);
    expect(isCellSolid(-9, -9)).toBe(false);
    expect(isCellSolid(25, 25)).toBe(false);
  });

  describe.each([
    ["NE", 14, 14, 11],
    ["NW", -14, 14, 11],
    ["SE", 14, -14, -11],
    ["SW", -14, -14, -11],
  ])("%s building at (%i, %i)", (_name, cx, cz, doorZ) => {
    it("has solid walls on the outer ring", () => {
      // A corner of the 7x7 footprint is always a wall.
      expect(isCellSolid(cx - 3, cz - 3)).toBe(true);
      expect(isCellSolid(cx + 3, cz + 3)).toBe(true);
    });

    it("has a hollow interior", () => {
      expect(isCellSolid(cx, cz)).toBe(false);
      expect(isCellSolid(cx + 1, cz + 1)).toBe(false);
      expect(isCellSolid(cx - 1, cz - 1)).toBe(false);
    });

    it("has an open doorway", () => {
      expect(isCellSolid(cx, doorZ)).toBe(false);
    });
  });
});

describe("collidesWithWorld", () => {
  it("reports open ground as collision-free", () => {
    expect(collidesWithWorld(8, 8)).toBe(false);
    expect(collidesWithWorld(-8, 0)).toBe(false);
    expect(collidesWithWorld(0, -8)).toBe(false);
  });

  it("collides with the solid fountain", () => {
    expect(collidesWithWorld(0, 0)).toBe(true);
  });

  it("collides just outside a solid cell edge (within player radius)", () => {
    // Fountain spans grid cells [-3, 4) on each axis (cells -3..3).
    // Just past the +x edge (x=4) but within the 0.25 radius should collide.
    expect(collidesWithWorld(4.1, 0)).toBe(true);
    // Well beyond the radius should not collide.
    expect(collidesWithWorld(4.5, 0)).toBe(false);
  });

  it("treats anything past the world boundary as a collision", () => {
    expect(collidesWithWorld(WORLD_BOUNDARY + 0.01, 0)).toBe(true);
    expect(collidesWithWorld(-WORLD_BOUNDARY - 0.01, 0)).toBe(true);
    expect(collidesWithWorld(0, WORLD_BOUNDARY + 0.01)).toBe(true);
    expect(collidesWithWorld(0, -WORLD_BOUNDARY - 0.01)).toBe(true);
  });

  it("allows movement right up to (but not past) the boundary", () => {
    expect(collidesWithWorld(WORLD_BOUNDARY, 0)).toBe(false);
    expect(collidesWithWorld(-WORLD_BOUNDARY, 0)).toBe(false);
  });
});

describe("computeMovement", () => {
  const base = (): MovementState => ({
    x: 8,
    z: 8,
    yaw: 0,
    inputX: 0,
    inputZ: 0,
    cameraYaw: 0,
  });

  it("keeps the player still when there is no input", () => {
    const state = base();
    const next = computeMovement(state, 1 / 30);
    expect(next.x).toBe(state.x);
    expect(next.z).toBe(state.z);
    expect(next.yaw).toBe(state.yaw);
  });

  it("moves forward along +z with inputZ=1 and zero camera yaw", () => {
    const state = { ...base(), inputZ: 1 };
    const next = computeMovement(state, 1);
    expect(next.z).toBeCloseTo(state.z + PLAYER_SPEED, 5);
    expect(next.x).toBeCloseTo(state.x, 5);
    // Faces +z => atan2(0, 1) = 0
    expect(next.yaw).toBeCloseTo(0, 5);
  });

  it("moves right along +x with inputX=1 and faces +x", () => {
    const state = { ...base(), inputX: 1 };
    const next = computeMovement(state, 1);
    expect(next.x).toBeCloseTo(state.x + PLAYER_SPEED, 5);
    expect(next.z).toBeCloseTo(state.z, 5);
    expect(next.yaw).toBeCloseTo(Math.PI / 2, 5);
  });

  it("normalizes diagonal input so it is not faster than a straight line", () => {
    // Small dt so both moves stay within open ground (no collision/sliding).
    const dt = 0.1;
    const straight = computeMovement({ ...base(), inputZ: 1 }, dt);
    const diagonal = computeMovement({ ...base(), inputX: 1, inputZ: 1 }, dt);

    const distStraight = Math.hypot(straight.x - 8, straight.z - 8);
    const distDiagonal = Math.hypot(diagonal.x - 8, diagonal.z - 8);

    expect(distDiagonal).toBeCloseTo(distStraight, 5);
    expect(distDiagonal).toBeCloseTo(PLAYER_SPEED * dt, 5);
  });

  it("rotates movement by the camera yaw", () => {
    // With cameraYaw = PI/2, forward (inputZ=1) points along +x.
    const state = { ...base(), inputZ: 1, cameraYaw: Math.PI / 2 };
    const next = computeMovement(state, 1);
    expect(next.x).toBeCloseTo(state.x + PLAYER_SPEED, 5);
    expect(next.z).toBeCloseTo(state.z, 5);
  });

  it("does not mutate the input state", () => {
    const state = { ...base(), inputZ: 1 };
    const snapshot = { ...state };
    computeMovement(state, 1);
    expect(state).toEqual(snapshot);
  });

  it("blocks movement into the fountain but still updates facing", () => {
    // Standing just north of the fountain, pushing south (into it).
    const state: MovementState = {
      x: 0,
      z: 4.3,
      yaw: 0,
      inputX: 0,
      inputZ: -1,
      cameraYaw: 0,
    };
    const next = computeMovement(state, 1);
    // Position should not have penetrated the fountain.
    expect(collidesWithWorld(next.x, next.z)).toBe(false);
    expect(next.z).toBeGreaterThanOrEqual(4.25 - 1e-6);
    // Facing should still point toward the input direction (-z => PI).
    expect(Math.abs(next.yaw)).toBeCloseTo(Math.PI, 5);
  });

  it("slides along a wall instead of stopping dead", () => {
    // Just north of the fountain moving diagonally (south + east). The south
    // component is blocked, but the player should slide east along +x.
    const state: MovementState = {
      x: 0,
      z: 4.3,
      yaw: 0,
      inputX: 1,
      inputZ: -1,
      cameraYaw: 0,
    };
    const next = computeMovement(state, 1);
    expect(collidesWithWorld(next.x, next.z)).toBe(false);
    expect(next.x).toBeGreaterThan(state.x); // slid along X
  });

  it("slides along Z when the X axis is blocked", () => {
    // Just east of the fountain, pushing west (blocked) and north. The west
    // component is blocked by the fountain, so the player slides north along +z.
    const state: MovementState = {
      x: 4.3,
      z: 0,
      yaw: 0,
      inputX: -1,
      inputZ: 1,
      cameraYaw: 0,
    };
    const next = computeMovement(state, 1);
    expect(collidesWithWorld(next.x, next.z)).toBe(false);
    expect(next.x).toBeCloseTo(state.x, 5); // X blocked, unchanged
    expect(next.z).toBeGreaterThan(state.z); // slid along Z
  });
});
