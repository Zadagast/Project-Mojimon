import { GameState, Player } from "../src/rooms/schema/GameState";

describe("Player schema", () => {
  it("has sensible defaults", () => {
    const p = new Player();
    expect(p.id).toBe("");
    expect(p.name).toBe("");
    expect(p.gender).toBe("male");
    expect(p.x).toBe(0);
    expect(p.y).toBe(0);
    expect(p.z).toBe(0);
    expect(p.yaw).toBe(0);
  });

  it("initializes server-side input tracking to zero", () => {
    const p = new Player();
    expect(p.inputX).toBe(0);
    expect(p.inputZ).toBe(0);
    expect(p.cameraYaw).toBe(0);
  });

  it("allows mutating position and input fields", () => {
    const p = new Player();
    p.id = "abc";
    p.x = 1.5;
    p.inputX = -1;
    expect(p.id).toBe("abc");
    expect(p.x).toBe(1.5);
    expect(p.inputX).toBe(-1);
  });
});

describe("GameState schema", () => {
  it("starts with an empty players map and the default world seed", () => {
    const state = new GameState();
    expect(state.players.size).toBe(0);
    expect(state.worldSeed).toBe(42);
  });

  it("supports adding, looking up and removing players", () => {
    const state = new GameState();
    const p = new Player();
    p.id = "session1";

    state.players.set("session1", p);
    expect(state.players.size).toBe(1);
    expect(state.players.get("session1")).toBe(p);

    state.players.delete("session1");
    expect(state.players.size).toBe(0);
    expect(state.players.get("session1")).toBeUndefined();
  });
});
