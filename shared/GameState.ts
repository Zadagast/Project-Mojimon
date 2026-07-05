import { Schema, MapSchema, type } from "@colyseus/schema";

export class Player extends Schema {
  @type("string") id: string = "";
  @type("number") x: number = 0;
  @type("number") y: number = 0;
  @type("number") z: number = 0;
  @type("number") yaw: number = 0;
  @type("string") name: string = "";
  @type("string") gender: string = "male";

  // Server-side input state (not synchronized via @type)
  inputX: number = 0;
  inputZ: number = 0;
  cameraYaw: number = 0;
}

export class GameState extends Schema {
  @type({ map: Player }) players = new MapSchema<Player>();
  @type("number") worldSeed: number = 42;
}
