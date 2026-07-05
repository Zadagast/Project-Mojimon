import { Room, Client } from "colyseus";
import { GameState, Player } from "./schema/GameState";
import { PLAYER_SPEED } from "@shared/constants";
import { computeMovementDirection, applySlidingMovement } from "@shared/movement";

export class GameRoom extends Room<GameState> {
  maxClients = 16;

  onCreate(options: any) {
    this.setState(new GameState());

    // Game loop running at ~30 FPS (33ms interval)
    this.setSimulationInterval((deltaTime) => this.update(deltaTime), 33.3);

    // Listen to client movement input
    this.onMessage("input", (client, message: { inputX: number; inputZ: number; cameraYaw: number }) => {
      const player = this.state.players.get(client.sessionId);
      if (player) {
        // Clamp inputs to [-1, 1] to prevent packet modification speed hacks
        player.inputX = Math.max(-1, Math.min(1, message.inputX || 0));
        player.inputZ = Math.max(-1, Math.min(1, message.inputZ || 0));
        player.cameraYaw = message.cameraYaw || 0;
      }
    });
  }

  onJoin(client: Client, options: any) {
    console.log(`Client joined: ${client.sessionId}`);
    
    const player = new Player();
    player.id = client.sessionId;
    player.name = options.name || `Player_${client.sessionId.substring(0, 4)}`;
    player.gender = options.gender || "male";
    
    // Spawn player on the North road just north of the central fountain
    player.x = (Math.random() - 0.5) * 0.8;
    player.y = 0.5; // Flat surface offset (half of character box height)
    player.z = 5.0 + (Math.random() - 0.5) * 1.5;
    player.yaw = 0;

    this.state.players.set(client.sessionId, player);
    console.log("Server players keys:", Array.from(this.state.players.keys()));
  }

  onLeave(client: Client, consented: boolean) {
    console.log(`Client left: ${client.sessionId}`);
    this.state.players.delete(client.sessionId);
  }

  onDispose() {
    console.log("Room disposed");
  }

  update(deltaTime: number) {
    const dtSec = deltaTime / 1000;

    this.state.players.forEach((player) => {
      const move = computeMovementDirection(player.inputX, player.inputZ, player.cameraYaw);

      if (move.dx !== 0 || move.dz !== 0) {
        player.yaw = move.yaw;
      }

      const result = applySlidingMovement(player.x, player.z, move.dx, move.dz, dtSec, PLAYER_SPEED);
      player.x = result.x;
      player.z = result.z;
    });
  }
}
