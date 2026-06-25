import { Schema, MapSchema, type } from "@colyseus/schema";

export class Player extends Schema {
  @type("string") id: string = "";
  @type("number") x: number = 0;
  @type("number") y: number = 0;
  @type("number") z: number = 0;
  @type("number") yaw: number = 0;
  @type("string") name: string = "";
  @type("string") gender: string = "male";

  // These are helper server-side properties (not synchronized to client schema directly unless needed, but here simple is fine)
  // We can track last input state here
  inputX: number = 0;
  inputZ: number = 0;
  cameraYaw: number = 0;
}

export class GameState extends Schema {
  @type({ map: Player }) players = new MapSchema<Player>();
  @type("number") worldSeed: number = 42; // Seed for deterministic grass generation
}
