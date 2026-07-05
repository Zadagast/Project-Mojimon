import { Room, Client } from "colyseus";
import { GameState, Player } from "./schema/GameState";

const MAX_NAME_LENGTH = 12;
const ALLOWED_GENDERS = ["male", "female"];

// Sanitize a client-supplied display name: coerce to string, strip control
// characters, collapse whitespace and enforce a hard length cap. Untrusted
// clients can bypass the client-side maxlength attribute, so this must run
// server-side.
function sanitizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeGender(raw: unknown): string {
  return typeof raw === "string" && ALLOWED_GENDERS.includes(raw) ? raw : "male";
}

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
        // Coerce to finite numbers first: a malicious client can send NaN,
        // Infinity, or non-number types that would otherwise corrupt the
        // authoritative movement/collision math.
        const inputX = Number.isFinite(message?.inputX) ? (message.inputX as number) : 0;
        const inputZ = Number.isFinite(message?.inputZ) ? (message.inputZ as number) : 0;
        const cameraYaw = Number.isFinite(message?.cameraYaw) ? (message.cameraYaw as number) : 0;

        // Clamp inputs to [-1, 1] to prevent packet modification speed hacks
        player.inputX = Math.max(-1, Math.min(1, inputX));
        player.inputZ = Math.max(-1, Math.min(1, inputZ));
        player.cameraYaw = cameraYaw;
      }
    });
  }

  onJoin(client: Client, options: any) {
    console.log(`Client joined: ${client.sessionId}`);
    
    const player = new Player();
    player.id = client.sessionId;
    player.name = sanitizeName(options?.name, `Player_${client.sessionId.substring(0, 4)}`);
    player.gender = sanitizeGender(options?.gender);
    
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
    const speed = 6.0; // Authors speed limit (units per second)

    this.state.players.forEach((player) => {
      // Calculate move direction relative to player's camera yaw
      // Forward direction: (sin(yaw), cos(yaw))
      // Right direction: (cos(yaw), -sin(yaw))
      const fwdX = Math.sin(player.cameraYaw);
      const fwdZ = Math.cos(player.cameraYaw);
      const rgtX = Math.cos(player.cameraYaw);
      const rgtZ = -Math.sin(player.cameraYaw);

      // Total vector based on WASD input
      let dx = fwdX * player.inputZ + rgtX * player.inputX;
      let dz = fwdZ * player.inputZ + rgtZ * player.inputX;

      // Normalize movement direction to prevent diagonal speed boosting
      const length = Math.sqrt(dx * dx + dz * dz);
      if (length > 0) {
        dx /= length;
        dz /= length;
        
        // Face the direction of movement
        player.yaw = Math.atan2(dx, dz);
      }

      // Update positions Authoritatively with sliding collision
      const newX = player.x + dx * speed * dtSec;
      const newZ = player.z + dz * speed * dtSec;

      if (!this.collidesWithWorld(newX, newZ)) {
        player.x = newX;
        player.z = newZ;
      } else {
        // Try sliding along X
        if (!this.collidesWithWorld(newX, player.z)) {
          player.x = newX;
        }
        // Try sliding along Z
        else if (!this.collidesWithWorld(player.x, newZ)) {
          player.z = newZ;
        }
      }
    });
  }

  private isCellSolid(gx: number, gz: number): boolean {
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

  private collidesWithWorld(px: number, pz: number): boolean {
    const boundary = 27.8;
    if (px < -boundary || px > boundary || pz < -boundary || pz > boundary) {
      return true;
    }

    const cellX = Math.floor(px);
    const cellZ = Math.floor(pz);
    const radius = 0.25;

    for (let gx = cellX - 1; gx <= cellX + 1; gx++) {
      for (let gz = cellZ - 1; gz <= cellZ + 1; gz++) {
        if (this.isCellSolid(gx, gz)) {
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
}
