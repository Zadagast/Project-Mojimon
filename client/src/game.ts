import {
  Engine,
  Scene,
  Vector3,
  HemisphericLight,
  DirectionalLight,
  ShadowGenerator,
  MeshBuilder,
  StandardMaterial,
  Color3,
  TransformNode,
  ArcRotateCamera,
  Matrix,
  Scalar,
  Mesh,
  Quaternion,
  DynamicTexture
} from "@babylonjs/core";
import { Client, Room } from "colyseus.js";
import { GameState, Player } from "./rooms/schema/GameState";

// Deterministic PRNG for client-side procedural generation
class SeededRandom {
  private seed: number;
  constructor(seed: number) {
    this.seed = seed;
  }
  next(): number {
    this.seed = (this.seed * 1664525 + 1013904223) % 4294967296;
    return this.seed / 4294967296;
  }
  nextRange(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}

interface ClientAvatar {
  root: TransformNode;
  head: TransformNode;
  body: TransformNode;
  leftArm: TransformNode;
  rightArm: TransformNode;
  leftLeg: TransformNode;
  rightLeg: TransformNode;
  targetPosition: Vector3;
  targetYaw: number;
  nameTag: any; // Dynamic billboard name
  defaultBodyY: number;
  defaultHeadY: number;
  walkWeight: number; // smooth state weight: 0 (idle) to 1 (walk)
}

export class Game {
  private nickname: string;
  private gender: string;
  private canvas!: HTMLCanvasElement;
  private engine!: Engine;
  private scene!: Scene;
  private camera!: ArcRotateCamera;
  private cameraPivot!: TransformNode;
  private shadowGenerator!: ShadowGenerator;
  private poolWaterTex?: DynamicTexture;
  private poolWaterTex2?: DynamicTexture;
  private voxelTex?: DynamicTexture;

  private colyseusClient!: Client;
  private room!: Room<GameState>;
  
  private avatars: Map<string, ClientAvatar> = new Map();
  private keysPressed: { [key: string]: boolean } = { w: false, a: false, s: false, d: false };
  private updateHUDCallback?: (status: string, extra?: any) => void;
  private animationTime: number = 0;
  private predictedPosition: Vector3 = new Vector3(0, 0.5, 0);
  private lastInputX: number = 0;
  private lastInputZ: number = 0;
  private lastSentYaw: number = 0;
  private lastInputSentTime: number = 0;

  constructor(nickname: string, gender: string) {
    this.nickname = nickname;
    this.gender = gender;
  }

  public init(hudCallback: (status: string, extra?: any) => void): void {
    this.updateHUDCallback = hudCallback;
    this.canvas = document.getElementById("renderCanvas") as HTMLCanvasElement;
    
    // Boot Babylon engine
    this.engine = new Engine(this.canvas, true, { preserveDrawingBuffer: true, stencil: true });
    this.scene = new Scene(this.engine);
    
    // Setup Scene Visuals (Fog & Sky color)
    this.scene.clearColor = new Color3(0.97, 0.96, 0.91).toColor4(1); // Warm cream background
    this.scene.fogMode = Scene.FOGMODE_EXP;
    this.scene.fogColor = new Color3(0.97, 0.96, 0.91);
    this.scene.fogDensity = 0.002; // Very clean/light fog for high-contrast voxel look

    // Create environment light
    const ambientLight = new HemisphericLight("ambient", new Vector3(0, 1, 0), this.scene);
    ambientLight.intensity = 0.35; // Soft warm ambient fill, doesn't wash out shadows
    ambientLight.diffuse = new Color3(0.98, 0.97, 0.93); // Soft cream daylight tint
    ambientLight.groundColor = new Color3(0.35, 0.45, 0.30); // Warm reflections from ground

    // Create main directional sun light for shadows
    const sunLight = new DirectionalLight("sun", new Vector3(-1.0, -1.8, -1.0), this.scene);
    sunLight.position = new Vector3(50, 95, 50); // Placed far upstream pointing at origin to cover entire grid
    sunLight.intensity = 1.5; // Stronger sun highlights for high contrast
    sunLight.diffuse = new Color3(1.0, 0.98, 0.94); // Soft warm sun glow
    
    // Enable autoUpdateExtends so Babylon.js dynamically computes the shadow frustum around active casters
    sunLight.autoUpdateExtends = true;
    sunLight.shadowMinZ = 1;
    sunLight.shadowMaxZ = 250;

    // Config shadow maps
    this.shadowGenerator = new ShadowGenerator(2048, sunLight);
    this.shadowGenerator.usePercentageCloserFiltering = true; // Use high-quality PCF shadows
    this.shadowGenerator.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
    this.shadowGenerator.darkness = 0.10; // Darker shadows to emphasize 3D forms
    this.shadowGenerator.bias = 0.005; // Prevent shadow acne on flat voxel surfaces
    this.shadowGenerator.normalBias = 0.02;

    // Create the camera pivot (follows the client's player neck)
    this.cameraPivot = new TransformNode("camera_pivot", this.scene);
    this.cameraPivot.position = new Vector3(0, 0.85, 0); // Neck pivot height

    // Setup custom ArcRotateCamera looking at the neck pivot
    this.camera = new ArcRotateCamera(
      "orbitCamera",
      -Math.PI / 2, // Alpha: rot around Y
      Math.PI / 3,  // Beta: pitch angle
      12,           // Radius: zoom distance
      Vector3.Zero(),
      this.scene
    );
    this.camera.lockedTarget = this.cameraPivot;
    
    // Limits
    this.camera.lowerRadiusLimit = 5;
    this.camera.upperRadiusLimit = 22;
    this.camera.lowerBetaLimit = 0.2;
    this.camera.upperBetaLimit = Math.PI / 2 - 0.05; // Lock camera just above horizon
    
    // Attach controls and limit rotation to Right-Click Drag only
    this.camera.attachControl(this.canvas, true);
    const pointersInput = this.camera.inputs.attached.pointers as any;
    if (pointersInput) {
      pointersInput.buttons = [2]; // Right Click rotates
      pointersInput.panningButtons = []; // Disable panning buttons
    }
    this.camera.panningSensibility = 0; // Disable camera panning completely

    // Keyboard bindings for movement
    this.setupKeyboard();

    // Render 50x50 grass voxel environment
    this.buildVoxelWorld();

    // Start Babylon render tick
    this.engine.runRenderLoop(() => {
      this.tick();
      this.scene.render();
    });

    // Handle window resize
    window.addEventListener("resize", () => {
      this.engine.resize();
    });

    // Connect to multiplayer
    this.connectToServer();
  }

  private setupKeyboard(): void {
    const handleKey = (e: KeyboardEvent, isDown: boolean) => {
      const key = e.key.toLowerCase();
      if (key === "w" || key === "a" || key === "s" || key === "d") {
        this.keysPressed[key] = isDown;
        this.sendInputToServer();
      }
    };

    window.addEventListener("keydown", (e) => handleKey(e, true));
    window.addEventListener("keyup", (e) => handleKey(e, false));
    
    // Prevent default context menu on right click to allow smooth rotation
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private sendInputToServer(force: boolean = false): void {
    if (!this.room) return;

    let inputX = 0;
    let inputZ = 0;
    if (this.keysPressed.w) inputZ += 1;
    if (this.keysPressed.s) inputZ -= 1;
    if (this.keysPressed.a) inputX -= 1;
    if (this.keysPressed.d) inputX += 1;

    const cameraYaw = -this.camera.alpha - Math.PI / 2;
    const hasMovement = inputX !== 0 || inputZ !== 0;
    const yawChanged = hasMovement && Math.abs(cameraYaw - this.lastSentYaw) > 0.03;
    const inputKeysChanged = inputX !== this.lastInputX || inputZ !== this.lastInputZ;

    const now = performance.now();
    const timeSinceLastSend = now - this.lastInputSentTime;

    // Send immediately if keys changed or forced.
    // Rate-limit pure yaw changes while walking to max 20Hz (50ms) to avoid network packet spam.
    if (force || inputKeysChanged || (yawChanged && timeSinceLastSend > 50)) {
      this.room.send("input", { inputX, inputZ, cameraYaw });
      this.lastInputX = inputX;
      this.lastInputZ = inputZ;
      this.lastSentYaw = cameraYaw;
      this.lastInputSentTime = now;
    }
  }

  private createVoxelTexture(): DynamicTexture {
    const dynamicTexture = new DynamicTexture("voxelBevelTex", { width: 128, height: 128 }, this.scene, true);
    const ctx = dynamicTexture.getContext();
    
    // Fill background with light gray/white (base for multiplication)
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 128, 128);
    
    // Draw subtle noise grain
    for (let x = 0; x < 128; x += 2) {
      for (let y = 0; y < 128; y += 2) {
        const val = Math.floor(Math.random() * 20); // subtle noise grain
        const noiseVal = 235 + val;
        ctx.fillStyle = `rgb(${noiseVal},${noiseVal},${noiseVal})`;
        ctx.fillRect(x, y, 2, 2);
      }
    }
    
    // Paint a beveled border
    // Highlight (Top and Left borders) - bright white
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(0, 128);
    ctx.lineTo(0, 0);
    ctx.lineTo(128, 0);
    ctx.stroke();
    
    // Shadow (Bottom and Right borders) - dark gray/shadow
    ctx.strokeStyle = "#777777";
    ctx.beginPath();
    ctx.moveTo(128, 0);
    ctx.lineTo(128, 128);
    ctx.lineTo(0, 128);
    ctx.stroke();
    
    // Inner thin border for extra pop
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#d0d0d0";
    ctx.strokeRect(4, 4, 120, 120);

    dynamicTexture.update();
    return dynamicTexture;
  }

  private createGlassTexture(): DynamicTexture {
    const dynamicTexture = new DynamicTexture("glassTex", { width: 128, height: 128 }, this.scene, true);
    dynamicTexture.hasAlpha = true;
    const ctx = dynamicTexture.getContext();
    
    // Clear first to keep transparent
    ctx.clearRect(0, 0, 128, 128);

    // Fill glass panes (with transparency)
    ctx.fillStyle = "rgba(115, 184, 230, 0.65)"; // Sky blue with opacity
    ctx.fillRect(8, 8, 112, 112);
    
    // Draw a dark blue/cyan grid inside (like window panes)
    ctx.lineWidth = 6;
    ctx.strokeStyle = "rgba(77, 144, 205, 0.8)";
    ctx.beginPath();
    ctx.moveTo(64, 8);
    ctx.lineTo(64, 120);
    ctx.moveTo(8, 64);
    ctx.lineTo(120, 64);
    ctx.stroke();

    // Paint a thick solid brown window frame border (fully opaque)
    ctx.lineWidth = 16;
    ctx.strokeStyle = "#61381f"; // Brown trim (0.38, 0.22, 0.12)
    ctx.strokeRect(8, 8, 112, 112);
    
    // Paint a light highlight inside the frame (opaque white)
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#ffffff";
    ctx.strokeRect(16, 16, 96, 96);

    dynamicTexture.update();
    return dynamicTexture;
  }

  // ── Voronoi cellular caustic texture (organic FFX PS2 style) ──
  private generateCausticPoolTexture(size: number, seed: number = 91731): DynamicTexture {
    const texture = new DynamicTexture("causticPoolTex", { width: size, height: size }, this.scene, true);
    const ctx = texture.getContext() as CanvasRenderingContext2D;
    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;

    // Deterministic seeded random
    let s = seed;
    const rand = (): number => { s = (s * 1664525 + 1013904223) & 0x7fffffff; return s / 0x7fffffff; };

    // Place tileable Voronoi seed points on an 8×8 grid with jitter
    const gridN = 8;
    const cellSz = size / gridN;
    const seeds: { fx: number; fy: number }[][] = [];
    for (let cy = 0; cy < gridN; cy++) {
      seeds[cy] = [];
      for (let cx = 0; cx < gridN; cx++) {
        seeds[cy][cx] = { fx: 0.12 + rand() * 0.76, fy: 0.12 + rand() * 0.76 };
      }
    }

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const cxI = Math.floor(px / cellSz);
        const cyI = Math.floor(py / cellSz);
        let d1 = 1e9, d2 = 1e9;

        // Check 5×5 neighbourhood for smoother result
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const ncx = ((cxI + dx) % gridN + gridN) % gridN;
            const ncy = ((cyI + dy) % gridN + gridN) % gridN;
            const sd = seeds[ncy][ncx];
            const sx = (cxI + dx + sd.fx) * cellSz;
            const sy = (cyI + dy + sd.fy) * cellSz;
            const ddx = px - sx, ddy = py - sy;
            const dist = Math.sqrt(ddx * ddx + ddy * ddy);
            if (dist < d1) { d2 = d1; d1 = dist; }
            else if (dist < d2) { d2 = dist; }
          }
        }

        // Edge glow: bright lines where cells meet (the "caustic web")
        const edge = (d2 - d1) / cellSz;
        const caustic = Math.pow(Math.max(0, 1.0 - edge * 2.8), 3.5);

        // Deep teal base → bright cyan-white caustic highlights
        const r = Math.floor(30  + caustic * 210);
        const g = Math.floor(185 + caustic * 70);
        const b = Math.floor(220 + caustic * 35);

        const idx = (py * size + px) * 4;
        data[idx]     = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255; // Fully opaque texture — alpha set on material
      }
    }

    ctx.putImageData(imgData, 0, 0);
    texture.update();
    return texture;
  }

  private buildVoxelWorld(): void {
    const groundSize = 60;
    const halfSize = groundSize / 2;
    const seed = 42; // Same seed from server
    const rng = new SeededRandom(seed);

    this.voxelTex = this.createVoxelTexture();
    const voxelTex = this.voxelTex;

    // Helper to create vertex-colored ground/cube base meshes
    const createVertexColoredBox = (name: string, width: number, height: number, depth: number, topColor: Color3, sideColor: Color3) => {
      const mesh = MeshBuilder.CreateBox(name, { width, height, depth }, this.scene);
      mesh.receiveShadows = true;
      const positions = mesh.getVerticesData("position")!;
      const normals = mesh.getVerticesData("normal")!;
      const colors = new Float32Array(positions.length / 3 * 4);
      for (let i = 0; i < positions.length / 3; i++) {
        const ny = normals[i * 3 + 1];
        if (ny > 0.5) {
          colors[i * 4] = topColor.r;
          colors[i * 4 + 1] = topColor.g;
          colors[i * 4 + 2] = topColor.b;
          colors[i * 4 + 3] = 1.0;
        } else {
          colors[i * 4] = sideColor.r;
          colors[i * 4 + 1] = sideColor.g;
          colors[i * 4 + 2] = sideColor.b;
          colors[i * 4 + 3] = 1.0;
        }
      }
      mesh.setVerticesData("color", colors);
      return mesh;
    };

    // Color definitions
    const dirtColor = new Color3(0.38, 0.22, 0.12);
    const evenGrassColor = new Color3(0.55, 0.85, 0.15); // Slightly brighter grass
    const oddGrassColor = new Color3(0.42, 0.70, 0.08); // Slightly darker grass for higher contrast
    const roadColor = new Color3(0.62, 0.42, 0.24);
    const stoneColor = new Color3(0.75, 0.73, 0.68);
    const woodColor = new Color3(0.65, 0.45, 0.28);

    // 1. Generate GROUND base meshes (height = 0.5)
    const groundGrassEven = createVertexColoredBox("groundGrassEven", 1, 0.5, 1, evenGrassColor, dirtColor);
    const groundGrassOdd = createVertexColoredBox("groundGrassOdd", 1, 0.5, 1, oddGrassColor, dirtColor);
    const groundRoad = createVertexColoredBox("groundRoad", 1, 0.5, 1, roadColor, dirtColor);
    const groundStone = createVertexColoredBox("groundStone", 1, 0.5, 1, stoneColor, dirtColor);
    const groundWood = createVertexColoredBox("groundWood", 1, 0.5, 1, woodColor, dirtColor);

    // Share the same bevel texture & matte clay material
    const groundMat = new StandardMaterial("groundMat", this.scene);
    groundMat.diffuseTexture = voxelTex;
    groundMat.diffuseColor = new Color3(1.0, 1.0, 1.0);
    groundMat.specularColor = new Color3(0, 0, 0);

    groundGrassEven.material = groundMat;
    groundGrassOdd.material = groundMat;
    groundRoad.material = groundMat;
    groundStone.material = groundMat;
    groundWood.material = groundMat;

    // Buffer arrays for ground meshes
    const groundGrassEvenMatrices: number[] = [];
    const groundGrassEvenColors: number[] = [];
    const groundGrassOddMatrices: number[] = [];
    const groundGrassOddColors: number[] = [];
    const groundRoadMatrices: number[] = [];
    const groundRoadColors: number[] = [];
    const groundStoneMatrices: number[] = [];
    const groundStoneColors: number[] = [];
    const groundWoodMatrices: number[] = [];
    const groundWoodColors: number[] = [];

    // 2. Generate tree raised base meshes (1x1x1 cubes)
    const grassCubeEven = createVertexColoredBox("grassCubeEven", 1, 1, 1, evenGrassColor, dirtColor);
    const grassCubeOdd = createVertexColoredBox("grassCubeOdd", 1, 1, 1, oddGrassColor, dirtColor);
    grassCubeEven.material = groundMat;
    grassCubeOdd.material = groundMat;

    const grassCubeEvenMatrices: number[] = [];
    const grassCubeEvenColors: number[] = [];
    const grassCubeOddMatrices: number[] = [];
    const grassCubeOddColors: number[] = [];

    // Tree trunk & leaves matrices
    const trunkMatrices: number[] = [];
    const trunkColors: number[] = [];
    const leavesMatrices: number[] = [];
    const leavesColors: number[] = [];

    // Town Square Building matrices
    const stoneMatrices: number[] = [];
    const stoneColors: number[] = [];
    const woodMatrices: number[] = [];
    const woodColors: number[] = [];
    const roofMatrices: number[] = [];
    const roofColors: number[] = [];
    const glassMatrices: number[] = [];
    const glassColors: number[] = [];
    const doorMatrices: number[] = [];
    const doorColors: number[] = [];

    // Generate Ground and Trees
    for (let x = -halfSize; x < halfSize; x++) {
      for (let z = -halfSize; z < halfSize; z++) {
        const translation = Matrix.Translation(x + 0.5, -0.25, z + 0.5);
        const shade = 0.92 + rng.next() * 0.08; // More pronounced ground variance

        // Populate ground thin instance arrays
        if (x >= -3 && x <= 3 && z >= -3 && z <= 3) {
          groundStoneMatrices.push(...translation.toArray());
          groundStoneColors.push(shade, shade, shade, 1);
        } else if (this.isRoadCell(x, z)) {
          groundRoadMatrices.push(...translation.toArray());
          groundRoadColors.push(shade, shade, shade, 1);
        } else if (this.isBuildingFloorCell(x, z)) {
          groundWoodMatrices.push(...translation.toArray());
          groundWoodColors.push(shade, shade, shade, 1);
        } else {
          const isEven = (Math.abs(x + z) % 2 === 0);
          if (isEven) {
            groundGrassEvenMatrices.push(...translation.toArray());
            groundGrassEvenColors.push(shade, shade, shade, 1);
          } else {
            groundGrassOddMatrices.push(...translation.toArray());
            groundGrassOddColors.push(shade, shade, shade, 1);
          }
        }

        // Check if this cell is on the outermost border rings for trees
        const distToLeft = x - (-halfSize);
        const distToRight = (halfSize - 1) - x;
        const distToBottom = z - (-halfSize);
        const distToTop = (halfSize - 1) - z;
        const minBorderDist = Math.min(distToLeft, distToRight, distToBottom, distToTop);

        const isBorderZone = minBorderDist === 1;
        if (isBorderZone) {
          const isHorizontalBorder = (distToBottom === 1 || distToTop === 1);
          const isVerticalBorder = (distToLeft === 1 || distToRight === 1);

          // Space trees every 8 cells to prevent overlapping and allow light/shadows through
          if (isHorizontalBorder) {
            if ((x + 29) % 8 !== 0) continue;
          } else if (isVerticalBorder) {
            if ((z + 29) % 8 !== 0) continue;
          } else {
            continue;
          }

          const posX = x + 0.5;
          const posZ = z + 0.5;

          // Grow trunk directly from ground level (Y = 0.5) to avoid raised platform culling
          const tMat = Matrix.Translation(posX, 0.5, posZ);
          trunkMatrices.push(...tMat.toArray());
          const shadeTrunk = rng.nextRange(0.85, 1.15);
          trunkColors.push(shadeTrunk * 0.38, shadeTrunk * 0.22, shadeTrunk * 0.12, 1);

          // 3D Voxel Foliage Tiers starting directly at Y = 1.5
          const baseShade = rng.nextRange(0.92, 1.08);

          const addFoliageVoxel = (dx: number, dy: number, dz: number, tierShade: number) => {
            const mat = Matrix.Translation(posX + dx, dy, posZ + dz);
            leavesMatrices.push(...mat.toArray());
            // Individual voxel shading variation (8% contrast)
            const voxelShade = baseShade * tierShade * (0.92 + rng.next() * 0.08);
            leavesColors.push(
              evenGrassColor.r * voxelShade,
              evenGrassColor.g * voxelShade,
              evenGrassColor.b * voxelShade,
              1
            );
          };

          // Tier 1 (Y = 1.5 & 2.5): 7x7 grid with corners cut
          for (let dy = 1.5; dy <= 2.5; dy += 1.0) {
            const tierShade = 0.90;
            for (let dx = -3; dx <= 3; dx++) {
              for (let dz = -3; dz <= 3; dz++) {
                if (Math.abs(dx) === 3 && Math.abs(dz) === 3) continue; // Cut corners
                addFoliageVoxel(dx, dy, dz, tierShade);
              }
            }
          }

          // Tier 2 (Y = 3.5 & 4.5): 5x5 grid with corners cut
          for (let dy = 3.5; dy <= 4.5; dy += 1.0) {
            const tierShade = 1.00;
            for (let dx = -2; dx <= 2; dx++) {
              for (let dz = -2; dz <= 2; dz++) {
                if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue; // Cut corners
                addFoliageVoxel(dx, dy, dz, tierShade);
              }
            }
          }

          // Tier 3 (Y = 5.5 & 6.5): 3x3 grid
          for (let dy = 5.5; dy <= 6.5; dy += 1.0) {
            const tierShade = 1.05;
            for (let dx = -1; dx <= 1; dx++) {
              for (let dz = -1; dz <= 1; dz++) {
                addFoliageVoxel(dx, dy, dz, tierShade);
              }
            }
          }

          // Peak (Y = 7.5): 1x1 voxel
          addFoliageVoxel(0, 7.5, 0, 1.10);
        }
      }
    }

    // Set buffers for the ground meshes
    groundGrassEven.thinInstanceSetBuffer("matrix", new Float32Array(groundGrassEvenMatrices), 16, true);
    groundGrassEven.thinInstanceSetBuffer("color", new Float32Array(groundGrassEvenColors), 4, true);
    groundGrassEven.thinInstanceRefreshBoundingInfo();

    groundGrassOdd.thinInstanceSetBuffer("matrix", new Float32Array(groundGrassOddMatrices), 16, true);
    groundGrassOdd.thinInstanceSetBuffer("color", new Float32Array(groundGrassOddColors), 4, true);
    groundGrassOdd.thinInstanceRefreshBoundingInfo();

    groundRoad.thinInstanceSetBuffer("matrix", new Float32Array(groundRoadMatrices), 16, true);
    groundRoad.thinInstanceSetBuffer("color", new Float32Array(groundRoadColors), 4, true);
    groundRoad.thinInstanceRefreshBoundingInfo();

    groundStone.thinInstanceSetBuffer("matrix", new Float32Array(groundStoneMatrices), 16, true);
    groundStone.thinInstanceSetBuffer("color", new Float32Array(groundStoneColors), 4, true);
    groundStone.thinInstanceRefreshBoundingInfo();

    groundWood.thinInstanceSetBuffer("matrix", new Float32Array(groundWoodMatrices), 16, true);
    groundWood.thinInstanceSetBuffer("color", new Float32Array(groundWoodColors), 4, true);
    groundWood.thinInstanceRefreshBoundingInfo();

    // Set buffers for the tree raised grass cubes
    grassCubeEven.thinInstanceSetBuffer("matrix", new Float32Array(grassCubeEvenMatrices), 16, true);
    grassCubeEven.thinInstanceSetBuffer("color", new Float32Array(grassCubeEvenColors), 4, true);
    grassCubeEven.thinInstanceRefreshBoundingInfo();
    this.shadowGenerator.addShadowCaster(grassCubeEven);

    grassCubeOdd.thinInstanceSetBuffer("matrix", new Float32Array(grassCubeOddMatrices), 16, true);
    grassCubeOdd.thinInstanceSetBuffer("color", new Float32Array(grassCubeOddColors), 4, true);
    grassCubeOdd.thinInstanceRefreshBoundingInfo();
    this.shadowGenerator.addShadowCaster(grassCubeOdd);


    // --- Town Square Central Fountain Rim ---
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        const isOuter = (Math.abs(dx) === 3 || Math.abs(dz) === 3);
        const isCorner = (Math.abs(dx) === 3 && Math.abs(dz) === 3);
        if (isOuter && !isCorner) {
          const mat = Matrix.Compose(
            new Vector3(1, 1.0, 1),
            Quaternion.Identity(),
            new Vector3(dx + 0.5, 0.5, dz + 0.5)
          );
          stoneMatrices.push(...mat.toArray());
          const shade = 0.85 + rng.next() * 0.15;
          // Harmonious warm stone gray rim
          stoneColors.push(shade * 0.68, shade * 0.66, shade * 0.61, 1);
        }
      }
    }


    // --- Four Symmetrical Buildings Generation (7x7 footprint, 3 blocks high walls) ---
    const buildings = [
      { name: "NE", cx: 14, cz: 14, doorDir: "South" },
      { name: "NW", cx: -14, cz: 14, doorDir: "South" },
      { name: "SE", cx: 14, cz: -14, doorDir: "North" },
      { name: "SW", cx: -14, cz: -14, doorDir: "North" }
    ];

    buildings.forEach(b => {
      // Loop relative coords for 7x7 footprint (dx and dz from -3 to 3)
      for (let dx = -3; dx <= 3; dx++) {
        for (let dz = -3; dz <= 3; dz++) {
          const absX = Math.abs(dx);
          const absZ = Math.abs(dz);
          const isOuter = (absX === 3 || absZ === 3);
          const isCorner = (absX === 3 && absZ === 3);

          // Check if this cell is the doorway (centered on the road-facing wall)
          let isDoor = false;
          if (b.doorDir === "West" && dx === -3 && dz === 0) isDoor = true;
          if (b.doorDir === "East" && dx === 3 && dz === 0) isDoor = true;
          if (b.doorDir === "North" && dx === 0 && dz === 3) isDoor = true;
          if (b.doorDir === "South" && dx === 0 && dz === -3) isDoor = true;

          // Check if this cell is a window
          let isWindow = false;
          if (isOuter && !isCorner && !isDoor) {
            if (absX === 3 && dz === 0) isWindow = true;
            if (absZ === 3 && dx === 0) isWindow = true;
          }

          const blockX = b.cx + dx + 0.5;
          const blockZ = b.cz + dz + 0.5;

          // Door yaw rotation
          const yaw = (b.doorDir === "East" || b.doorDir === "West") ? Math.PI / 2 : 0;
          const doorRotation = Quaternion.RotationYawPitchRoll(yaw, 0, 0);

          if (isOuter) {
            // Layer 1 (Foundation): Dark brown wood/stone trim, height Y=0.5 (scale Y=1.0)
            if (!isDoor) {
              const matL1 = Matrix.Compose(
                new Vector3(1, 1.0, 1),
                Quaternion.Identity(),
                new Vector3(blockX, 0.5, blockZ)
              );
              stoneMatrices.push(...matL1.toArray());
              const shade = 0.88 + rng.next() * 0.12;
              stoneColors.push(shade * 0.38, shade * 0.22, shade * 0.12, 1);
            }

            // Layer 2: Clean white/cream wall, height Y=1.5 (scale Y=1.0)
            if (!isDoor) {
              const matL2 = Matrix.Compose(
                new Vector3(1, 1.0, 1),
                Quaternion.Identity(),
                new Vector3(blockX, 1.5, blockZ)
              );
              woodMatrices.push(...matL2.toArray());
              // Increased shading variation (14% contrast range) for white bricks
              const shade = 0.86 + rng.next() * 0.14;
              woodColors.push(shade * 0.95, shade * 0.94, shade * 0.90, 1);
            }

            // Layer 3 (Window/Wall): Glass or Clean white/cream wall, height Y=2.5 (scale Y=1.0)
            if (isDoor) {
              const matL3 = Matrix.Compose(
                new Vector3(1, 1.0, 1),
                Quaternion.Identity(),
                new Vector3(blockX, 2.5, blockZ)
              );
              woodMatrices.push(...matL3.toArray());
              const shade = 0.86 + rng.next() * 0.14;
              woodColors.push(shade * 0.95, shade * 0.94, shade * 0.90, 1);
            } else {
              if (isWindow) {
                const matL3 = Matrix.Compose(
                  new Vector3(1, 1.0, 1),
                  Quaternion.Identity(),
                  new Vector3(blockX, 2.5, blockZ)
                );
                glassMatrices.push(...matL3.toArray());
                glassColors.push(1.0, 1.0, 1.0, 1.0); // Use white so the frame-and-glass texture maps exactly
              } else {
                const matL3 = Matrix.Compose(
                  new Vector3(1, 1.0, 1),
                  Quaternion.Identity(),
                  new Vector3(blockX, 2.5, blockZ)
                );
                woodMatrices.push(...matL3.toArray());
                const shade = 0.86 + rng.next() * 0.14;
                woodColors.push(shade * 0.95, shade * 0.94, shade * 0.90, 1);
              }
            }

            // Door blocks: Render a visual 2-block-tall door centered at Y=1.0 if isDoor
            if (isDoor) {
              const shade = 0.85 + rng.next() * 0.15;
              const matDoor = Matrix.Compose(
                new Vector3(1, 1.0, 1),
                doorRotation,
                new Vector3(blockX, 1.0, blockZ)
              );
              doorMatrices.push(...matDoor.toArray());
              doorColors.push(shade * 0.38, shade * 0.22, shade * 0.12, 1);
            }

            // Gable wall supports under slanted roof (above height 3.0) (scale Y=1.0)
            const isRidgeNS = (b.doorDir === "North" || b.doorDir === "South");
            if (isRidgeNS) {
              if (absZ === 3) {
                if (absX === 2) {
                  const matG = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 3.5, blockZ)
                  );
                  woodMatrices.push(...matG.toArray());
                  woodColors.push(0.95 * 0.9, 0.94 * 0.9, 0.90 * 0.9, 1);
                } else if (absX === 1) {
                  const matG1 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 3.5, blockZ)
                  );
                  const matG2 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 4.5, blockZ)
                  );
                  woodMatrices.push(...matG1.toArray(), ...matG2.toArray());
                  woodColors.push(0.95 * 0.9, 0.94 * 0.9, 0.90 * 0.9, 1, 0.95 * 0.85, 0.94 * 0.85, 0.90 * 0.85, 1);
                } else if (dx === 0) {
                  const matG1 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 3.5, blockZ)
                  );
                  const matG2 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 4.5, blockZ)
                  );
                  const matG3 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 5.5, blockZ)
                  );
                  woodMatrices.push(...matG1.toArray(), ...matG2.toArray(), ...matG3.toArray());
                  woodColors.push(
                    0.95 * 0.9, 0.94 * 0.9, 0.90 * 0.9, 1,
                    0.95 * 0.85, 0.94 * 0.85, 0.90 * 0.85, 1,
                    0.95 * 0.8, 0.94 * 0.8, 0.90 * 0.8, 1
                  );
                }
              }
            } else {
              if (absX === 3) {
                if (absZ === 2) {
                  const matG = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 3.5, blockZ)
                  );
                  woodMatrices.push(...matG.toArray());
                  woodColors.push(0.95 * 0.9, 0.94 * 0.9, 0.90 * 0.9, 1);
                } else if (absZ === 1) {
                  const matG1 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 3.5, blockZ)
                  );
                  const matG2 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 4.5, blockZ)
                  );
                  woodMatrices.push(...matG1.toArray(), ...matG2.toArray());
                  woodColors.push(0.95 * 0.9, 0.94 * 0.9, 0.90 * 0.9, 1, 0.95 * 0.85, 0.94 * 0.85, 0.90 * 0.85, 1);
                } else if (dz === 0) {
                  const matG1 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 3.5, blockZ)
                  );
                  const matG2 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 4.5, blockZ)
                  );
                  const matG3 = Matrix.Compose(
                    new Vector3(1, 1.0, 1),
                    Quaternion.Identity(),
                    new Vector3(blockX, 5.5, blockZ)
                  );
                  woodMatrices.push(...matG1.toArray(), ...matG2.toArray(), ...matG3.toArray());
                  woodColors.push(
                    0.95 * 0.9, 0.94 * 0.9, 0.90 * 0.9, 1,
                    0.95 * 0.85, 0.94 * 0.85, 0.90 * 0.85, 1,
                    0.95 * 0.8, 0.94 * 0.8, 0.90 * 0.8, 1
                  );
                }
              }
            }
          }
        }
      }

      // Slanted A-Frame Roof Blocks with 1-block eave overhangs (scale Y=1.0)
      const isRidgeNS = (b.doorDir === "North" || b.doorDir === "South");
      for (let rx = -4; rx <= 4; rx++) {
        for (let rz = -4; rz <= 4; rz++) {
          const absRX = Math.abs(rx);
          const absRZ = Math.abs(rz);

          if (isRidgeNS) {
            let roofY = 0;
            if (absRX === 4) roofY = 3.5;
            else if (absRX === 3) roofY = 3.5;
            else if (absRX === 2) roofY = 4.5;
            else if (absRX === 1) roofY = 5.5;
            else if (rx === 0) roofY = 6.5;

            const blockX = b.cx + rx + 0.5;
            const blockZ = b.cz + rz + 0.5;

            const matRoof = Matrix.Compose(
              new Vector3(1, 1.0, 1),
              Quaternion.Identity(),
              new Vector3(blockX, roofY, blockZ)
            );
            roofMatrices.push(...matRoof.toArray());
            // Increased shading variation (16% contrast range) for red clay tiles
            const shade = 0.84 + rng.next() * 0.16;
            roofColors.push(0.88 * shade, 0.12 * shade, 0.12 * shade, 1);
          } else {
            let roofY = 0;
            if (absRZ === 4) roofY = 3.5;
            else if (absRZ === 3) roofY = 3.5;
            else if (absRZ === 2) roofY = 4.5;
            else if (absRZ === 1) roofY = 5.5;
            else if (rz === 0) roofY = 6.5;

            const blockX = b.cx + rx + 0.5;
            const blockZ = b.cz + rz + 0.5;

            const matRoof = Matrix.Compose(
              new Vector3(1, 1.0, 1),
              Quaternion.Identity(),
              new Vector3(blockX, roofY, blockZ)
            );
            roofMatrices.push(...matRoof.toArray());
            const shade = 0.84 + rng.next() * 0.16;
            roofColors.push(0.88 * shade, 0.12 * shade, 0.12 * shade, 1);
          }
        }
      }

      // Add brick chimney rising from the North-West side of the roof (dx = -2, dz = 2)
      // Height from Y = 4.5 to Y = 6.5
      for (let cy = 4.5; cy <= 6.5; cy += 1.0) {
        const blockX = b.cx - 2 + 0.5;
        const blockZ = b.cz + 2 + 0.5;
        const matC = Matrix.Compose(
          new Vector3(1, 1.0, 1),
          Quaternion.Identity(),
          new Vector3(blockX, cy, blockZ)
        );
        stoneMatrices.push(...matC.toArray());
        const shade = 0.85 + rng.next() * 0.15;
        // Dark brown matching foundation/door
        stoneColors.push(shade * 0.38, shade * 0.22, shade * 0.12, 1);
      }
    });

    // --- Create Town Square base meshes and assign materials ---
    const stoneBase = MeshBuilder.CreateBox("stoneBase", { width: 1.0, height: 1.0, depth: 1.0 }, this.scene);
    stoneBase.receiveShadows = true;
    const stoneMat = new StandardMaterial("stoneMat", this.scene);
    stoneMat.diffuseTexture = voxelTex;
    stoneMat.diffuseColor = new Color3(1.0, 1.0, 1.0);
    stoneMat.specularColor = new Color3(0, 0, 0); // Matte clay
    stoneBase.material = stoneMat;
    stoneBase.thinInstanceSetBuffer("matrix", new Float32Array(stoneMatrices), 16, true);
    stoneBase.thinInstanceSetBuffer("color", new Float32Array(stoneColors), 4, true);
    stoneBase.thinInstanceRefreshBoundingInfo();
    this.shadowGenerator.addShadowCaster(stoneBase);

    const woodBase = MeshBuilder.CreateBox("woodBase", { width: 1.0, height: 1.0, depth: 1.0 }, this.scene);
    woodBase.receiveShadows = true;
    const woodMat = new StandardMaterial("woodMat", this.scene);
    woodMat.diffuseTexture = voxelTex;
    woodMat.diffuseColor = new Color3(1.0, 1.0, 1.0);
    woodMat.specularColor = new Color3(0, 0, 0); // Matte clay
    woodBase.material = woodMat;
    woodBase.thinInstanceSetBuffer("matrix", new Float32Array(woodMatrices), 16, true);
    woodBase.thinInstanceSetBuffer("color", new Float32Array(woodColors), 4, true);
    woodBase.thinInstanceRefreshBoundingInfo();
    this.shadowGenerator.addShadowCaster(woodBase);

    const roofBase = MeshBuilder.CreateBox("roofBase", { width: 1.0, height: 1.0, depth: 1.0 }, this.scene);
    roofBase.receiveShadows = true;
    const roofMat = new StandardMaterial("roofMat", this.scene);
    roofMat.diffuseTexture = voxelTex;
    roofMat.diffuseColor = new Color3(1.0, 1.0, 1.0);
    roofMat.specularColor = new Color3(0, 0, 0); // Matte clay
    roofBase.material = roofMat;
    roofBase.thinInstanceSetBuffer("matrix", new Float32Array(roofMatrices), 16, true);
    roofBase.thinInstanceSetBuffer("color", new Float32Array(roofColors), 4, true);
    roofBase.thinInstanceRefreshBoundingInfo();
    this.shadowGenerator.addShadowCaster(roofBase);

    // ── Pool water materials (Double-layered flat pool with parallax caustics) ──
    const poolMat = new StandardMaterial("poolMat", this.scene);
    const poolWaterTex = this.generateCausticPoolTexture(256, 91731); // Seed 1
    poolWaterTex.wrapU = 1;
    poolWaterTex.wrapV = 1;
    this.poolWaterTex = poolWaterTex;
    poolMat.diffuseTexture = poolWaterTex;
    poolMat.diffuseColor  = new Color3(0.5, 0.85, 0.95);
    poolMat.emissiveColor = new Color3(0.1, 0.4, 0.55); // Vibrant turquoise inner glow
    poolMat.specularColor = new Color3(0, 0, 0);
    poolMat.specularPower = 32;
    poolMat.alpha = 0.50; // Top layer semi-transparency
    poolMat.backFaceCulling = false;

    const poolMat2 = new StandardMaterial("poolMat2", this.scene);
    const poolWaterTex2 = this.generateCausticPoolTexture(256, 55317); // Seed 2
    poolWaterTex2.wrapU = 1;
    poolWaterTex2.wrapV = 1;
    this.poolWaterTex2 = poolWaterTex2;
    poolMat2.diffuseTexture = poolWaterTex2;
    poolMat2.diffuseColor  = new Color3(0.45, 0.72, 0.9);
    poolMat2.emissiveColor = new Color3(0.05, 0.3, 0.45); // Deeper base blue
    poolMat2.specularColor = new Color3(0, 0, 0);
    poolMat2.specularPower = 64;
    poolMat2.alpha = 0.60; // Bottom layer base depth opacity
    poolMat2.backFaceCulling = false;

    // 1. Lower Pool Water: Double-layered flat pool (Y=0.70 and Y=0.67)
    const lowerPool = MeshBuilder.CreateGround("lowerPool", { width: 4.84, height: 4.84 }, this.scene);
    lowerPool.position.set(0.5, 0.70, 0.5);
    lowerPool.material = poolMat;
    lowerPool.receiveShadows = true;

    const lowerPool2 = MeshBuilder.CreateGround("lowerPool2", { width: 4.84, height: 4.84 }, this.scene);
    lowerPool2.position.set(0.5, 0.67, 0.5);
    lowerPool2.material = poolMat2;
    lowerPool2.receiveShadows = true;

    const glassBase = MeshBuilder.CreateBox("glassBase", { width: 1.0, height: 1.0, depth: 1.0 }, this.scene);
    glassBase.receiveShadows = true;
    const glassMat = new StandardMaterial("glassMat", this.scene);
    glassMat.diffuseTexture = this.createGlassTexture();
    glassMat.diffuseTexture.hasAlpha = true;
    glassMat.useAlphaFromDiffuseTexture = true;
    glassMat.diffuseColor = new Color3(1.0, 1.0, 1.0);
    glassMat.emissiveColor = new Color3(0.05, 0.12, 0.20); // Soft blue glow
    glassMat.specularColor = new Color3(0, 0, 0); // Matte clay
    glassBase.material = glassMat;
    glassBase.thinInstanceSetBuffer("matrix", new Float32Array(glassMatrices), 16, true);
    glassBase.thinInstanceSetBuffer("color", new Float32Array(glassColors), 4, true);
    glassBase.thinInstanceRefreshBoundingInfo();

    // Helper to assign vertex colors for realistic door details
    const assignVertexColor = (mesh: Mesh, r: number, g: number, b: number) => {
      const vertexCount = mesh.getTotalVertices();
      const colors = new Float32Array(vertexCount * 4);
      for (let i = 0; i < vertexCount; i++) {
        colors[i * 4] = r;
        colors[i * 4 + 1] = g;
        colors[i * 4 + 2] = b;
        colors[i * 4 + 3] = 1.0;
      }
      mesh.setVerticesData("color", colors);
    };

    const doorParts: Mesh[] = [];

    // 1. Main door panel slab (height = 2.0, centered at Y = 0)
    const mainPanel = MeshBuilder.CreateBox("mainPanel", { width: 0.94, height: 2.0, depth: 0.1 }, this.scene);
    assignVertexColor(mainPanel, 1.0, 1.0, 1.0); // base white to multiply with Mahogany instance color
    doorParts.push(mainPanel);

    // 2. Add 4 panel details on the front and back for realistic door styling
    const panelConfigs = [
      // Front face panels (Z = 0.055)
      { w: 0.32, h: 0.7, x: -0.2, y: 0.45, z: 0.055 },
      { w: 0.32, h: 0.7, x: 0.2, y: 0.45, z: 0.055 },
      { w: 0.32, h: 0.7, x: -0.2, y: -0.45, z: 0.055 },
      { w: 0.32, h: 0.7, x: 0.2, y: -0.45, z: 0.055 },
      // Back face panels (Z = -0.055)
      { w: 0.32, h: 0.7, x: -0.2, y: 0.45, z: -0.055 },
      { w: 0.32, h: 0.7, x: 0.2, y: 0.45, z: -0.055 },
      { w: 0.32, h: 0.7, x: -0.2, y: -0.45, z: -0.055 },
      { w: 0.32, h: 0.7, x: 0.2, y: -0.45, z: -0.055 }
    ];

    panelConfigs.forEach((cfg, idx) => {
      const p = MeshBuilder.CreateBox(`panel_${idx}`, { width: cfg.w, height: cfg.h, depth: 0.015 }, this.scene);
      p.position.set(cfg.x, cfg.y, cfg.z);
      p.bakeCurrentTransformIntoVertices();
      assignVertexColor(p, 0.95, 0.95, 0.95); // slightly lighter tone for panel definition
      doorParts.push(p);
    });

    // 3. Doorknob plates (dark grey / wrought iron)
    const plateFront = MeshBuilder.CreateBox("plateFront", { width: 0.06, height: 0.22, depth: 0.01 }, this.scene);
    plateFront.position.set(0.33, -0.05, 0.055);
    plateFront.bakeCurrentTransformIntoVertices();
    assignVertexColor(plateFront, 0.2, 0.2, 0.2);
    doorParts.push(plateFront);

    const plateBack = MeshBuilder.CreateBox("plateBack", { width: 0.06, height: 0.22, depth: 0.01 }, this.scene);
    plateBack.position.set(0.33, -0.05, -0.055);
    plateBack.bakeCurrentTransformIntoVertices();
    assignVertexColor(plateBack, 0.2, 0.2, 0.2);
    doorParts.push(plateBack);

    // 4. Doorknobs (golden/brass/bronze)
    const knobFront = MeshBuilder.CreateBox("knobFront", { width: 0.05, height: 0.05, depth: 0.05 }, this.scene);
    knobFront.position.set(0.33, -0.05, 0.08);
    knobFront.bakeCurrentTransformIntoVertices();
    assignVertexColor(knobFront, 1.0, 0.8, 0.25);
    doorParts.push(knobFront);

    const knobBack = MeshBuilder.CreateBox("knobBack", { width: 0.05, height: 0.05, depth: 0.05 }, this.scene);
    knobBack.position.set(0.33, -0.05, -0.08);
    knobBack.bakeCurrentTransformIntoVertices();
    assignVertexColor(knobBack, 1.0, 0.8, 0.25);
    doorParts.push(knobBack);

    // Merge all door elements into a single mesh
    const doorBase = Mesh.MergeMeshes(doorParts, true, true, undefined, false, false) as Mesh;
    doorBase.name = "doorBase";
    doorBase.receiveShadows = true;

    const doorMat = new StandardMaterial("doorMat", this.scene);
    doorMat.diffuseTexture = voxelTex;
    doorMat.diffuseColor = new Color3(1.0, 1.0, 1.0);
    doorMat.specularColor = new Color3(0, 0, 0); // Matte clay
    doorBase.material = doorMat;

    doorBase.thinInstanceSetBuffer("matrix", new Float32Array(doorMatrices), 16, true);
    doorBase.thinInstanceSetBuffer("color", new Float32Array(doorColors), 4, true);
    doorBase.thinInstanceRefreshBoundingInfo();
    this.shadowGenerator.addShadowCaster(doorBase);


    // 3. Generate BORDER PINE TREES using Voxel instances
    // Trunk mesh (1x1x1 solid cube)
    const trunkBase = MeshBuilder.CreateBox("trunkBase", { width: 1.0, height: 1.0, depth: 1.0 }, this.scene);
    trunkBase.receiveShadows = true;
    const trunkMat = new StandardMaterial("trunkMat", this.scene);
    trunkMat.diffuseTexture = voxelTex;
    trunkMat.diffuseColor = new Color3(1.0, 1.0, 1.0);
    trunkMat.specularColor = new Color3(0, 0, 0); // Matte clay
    trunkBase.material = trunkMat;
    trunkBase.thinInstanceSetBuffer("matrix", new Float32Array(trunkMatrices), 16, true);
    trunkBase.thinInstanceSetBuffer("color", new Float32Array(trunkColors), 4, true);
    trunkBase.thinInstanceRefreshBoundingInfo();
    this.shadowGenerator.addShadowCaster(trunkBase);

    // Leaves mesh (1x1x1 solid cube)
    const leavesCubeBase = MeshBuilder.CreateBox("leavesCubeBase", { width: 1.0, height: 1.0, depth: 1.0 }, this.scene);
    leavesCubeBase.receiveShadows = true;
    const leavesMat = new StandardMaterial("leavesMat", this.scene);
    leavesMat.diffuseTexture = voxelTex;
    leavesMat.diffuseColor = new Color3(1.0, 1.0, 1.0);
    leavesMat.specularColor = new Color3(0, 0, 0); // Matte clay
    leavesCubeBase.material = leavesMat;
    leavesCubeBase.thinInstanceSetBuffer("matrix", new Float32Array(leavesMatrices), 16, true);
    leavesCubeBase.thinInstanceSetBuffer("color", new Float32Array(leavesColors), 4, true);
    leavesCubeBase.thinInstanceRefreshBoundingInfo();
    this.shadowGenerator.addShadowCaster(leavesCubeBase);
  }

  private async connectToServer(): Promise<void> {
    if (this.updateHUDCallback) this.updateHUDCallback("connecting");

    this.colyseusClient = new Client("ws://localhost:2567");

    try {
      this.room = await this.colyseusClient.joinOrCreate<GameState>("game_room", {
        name: this.nickname,
        gender: this.gender
      });
      console.log("Joined room:", this.room.id);
      
      this.room.onStateChange((state) => {
        console.log("onStateChange state:", state);
        console.log("onStateChange worldSeed:", state?.worldSeed);
        if (state && state.players) {
          console.log("onStateChange players keys:", Array.from(state.players.keys()));
        }
      });

      if (this.updateHUDCallback) this.updateHUDCallback("connected");

      // Surface server-reported room errors instead of letting them pass silently.
      this.room.onError((code: number, message?: string) => {
        console.error(`Colyseus room error [${code}]: ${message ?? "unknown error"}`);
        if (this.updateHUDCallback) this.updateHUDCallback("disconnected");
      });

      // Detect connection loss after a successful join (server crash, network drop).
      // Without this the client would appear "connected" forever and never recover.
      this.room.onLeave((code: number) => {
        console.warn(`Left room (code ${code}).`);
        if (this.updateHUDCallback) this.updateHUDCallback("disconnected");

        // Colyseus close codes >= 1000 that are not a normal/consented close (1000)
        // indicate an abnormal disconnect worth retrying.
        if (code !== 1000) {
          console.warn("Abnormal disconnect — attempting to reconnect in 5s.");
          setTimeout(() => this.connectToServer(), 5000);
        }
      });

      // Handle players state additions/removals
      this.room.state.players.onAdd((player: Player, sessionId: string) => {
        console.log("onAdd player:", sessionId, player);
        this.spawnPlayerAvatar(sessionId, player);
        this.triggerPlayersHUDUpdate();
      });

      this.room.state.players.onRemove((_player: any, sessionId: string) => {
        console.log("onRemove player:", sessionId);
        this.removePlayerAvatar(sessionId);
        this.triggerPlayersHUDUpdate();
      });

    } catch (e) {
      console.error("Colyseus connection error:", e);
      if (this.updateHUDCallback) this.updateHUDCallback("disconnected");
      // Try reconnecting in 5s
      setTimeout(() => this.connectToServer(), 5000);
    }
  }

  private triggerPlayersHUDUpdate(): void {
    if (!this.updateHUDCallback || !this.room) return;
    
    const list: { id: string; name: string; isMe: boolean }[] = [];
    this.room.state.players.forEach((p: Player) => {
      list.push({
        id: p.id,
        name: p.name,
        isMe: p.id === this.room.sessionId
      });
    });
    
    this.updateHUDCallback("players_update", list);
  }

  private spawnPlayerAvatar(sessionId: string, player: Player): void {
    const isMe = sessionId === this.room.sessionId;
    
    // Create container root
    const root = new TransformNode(`player_${sessionId}`, this.scene);
    root.position.set(player.x, player.y, player.z);
    
    const isFemale = player.gender === "female";

     // Humanized Materials
    const skinMat = new StandardMaterial(`avatar_skin_${sessionId}`, this.scene);
    skinMat.diffuseColor = new Color3(1.0, 0.85, 0.73); // Peach skin color
    skinMat.specularColor = new Color3(0, 0, 0);

    const hairMat = new StandardMaterial(`avatar_hair_${sessionId}`, this.scene);
    hairMat.diffuseColor = isFemale ? new Color3(0.95, 0.75, 0.2) : new Color3(0.38, 0.22, 0.12); // Golden Blonde / Rich Warm Brown
    hairMat.specularColor = new Color3(0, 0, 0);

    const clothingMat = new StandardMaterial(`avatar_clothing_${sessionId}`, this.scene);
    clothingMat.diffuseColor = isFemale ? new Color3(0.92, 0.40, 0.45) : new Color3(0.10, 0.65, 0.75); // Soft Coral Pink / Soft Teal
    clothingMat.specularColor = new Color3(0, 0, 0);

    const pantsMat = new StandardMaterial(`avatar_pants_${sessionId}`, this.scene);
    pantsMat.diffuseColor = isFemale ? new Color3(0.92, 0.40, 0.45) : new Color3(0.25, 0.25, 0.25); // Skirt / dark gray shorts
    pantsMat.specularColor = new Color3(0, 0, 0);

    const shoeMat = new StandardMaterial(`avatar_shoes_${sessionId}`, this.scene);
    shoeMat.diffuseColor = isFemale ? new Color3(0.38, 0.22, 0.12) : new Color3(0.95, 0.94, 0.90); // Dark brown / white sneakers
    shoeMat.specularColor = new Color3(0, 0, 0);

    const eyeMat = new StandardMaterial(`avatar_eyes_${sessionId}`, this.scene);
    eyeMat.diffuseColor = new Color3(0.08, 0.12, 0.2); // Blue-black pupils
    eyeMat.specularColor = new Color3(0, 0, 0);

    const whiteMat = new StandardMaterial(`avatar_white_${sessionId}`, this.scene);
    whiteMat.diffuseColor = new Color3(0.95, 0.94, 0.90);
    whiteMat.specularColor = new Color3(0, 0, 0);

    const mouthMat = new StandardMaterial(`avatar_mouth_${sessionId}`, this.scene);
    mouthMat.diffuseColor = new Color3(0.9, 0.35, 0.4); // Soft pinkish mouth
    mouthMat.specularColor = new Color3(0.05, 0.05, 0.05);

    // Apply voxel world texture to player materials for a unified textured/beveled voxel look
    if (this.voxelTex) {
      skinMat.diffuseTexture = this.voxelTex;
      hairMat.diffuseTexture = this.voxelTex;
      clothingMat.diffuseTexture = this.voxelTex;
      pantsMat.diffuseTexture = this.voxelTex;
      shoeMat.diffuseTexture = this.voxelTex;
      eyeMat.diffuseTexture = this.voxelTex;
      whiteMat.diffuseTexture = this.voxelTex;
      mouthMat.diffuseTexture = this.voxelTex;
    }

    // Create voxel character parts
    // Shift coordinates down so that the feet bottom is at -0.5 relative to root
    // When root is at authoritative y = 0.5, feet rest exactly at y = 0.0
    const defaultBodyY = isFemale ? 0.46 : 0.56;
    const defaultHeadY = isFemale ? 1.07 : 1.23;
    const neckY = isFemale ? 0.83 : 0.97;
    const shoulderY = isFemale ? 0.68 : 0.82;
    const legY = isFemale ? 0.14 : 0.20;

    let bodyWidth = 0.46;
    let bodyHeight = 0.72;
    let bodyDepth = 0.3;
    let bodyY = defaultBodyY;
    let headSize = 0.42;
    let headY = defaultHeadY;
    let neckWidth = 0.14;
    let neckHeight = 0.10;
    let neckDepth = 0.14;

    if (isFemale) {
      bodyWidth = 0.36;
      bodyHeight = 0.64;
      bodyDepth = 0.24;
      bodyY = defaultBodyY;
      headSize = 0.38;
      headY = defaultHeadY;
      neckWidth = 0.12;
      neckHeight = 0.10;
      neckDepth = 0.12;
    }

    // Torso Body
    const body = MeshBuilder.CreateBox("body", { width: bodyWidth, height: bodyHeight, depth: bodyDepth }, this.scene);
    body.position.y = bodyY;
    body.parent = root;
    body.material = clothingMat;
    this.shadowGenerator.addShadowCaster(body);

    if (isFemale) {
      // Flared skirt at the bottom of the body
      const skirt = MeshBuilder.CreateBox("skirt", { width: 0.44, height: 0.28, depth: 0.32 }, this.scene);
      skirt.position.set(0, -0.20, 0);
      skirt.parent = body;
      skirt.material = clothingMat;
      this.shadowGenerator.addShadowCaster(skirt);
    }

    // Neck Block (Parented to body to prevent any gaps during animations)
    const neck = MeshBuilder.CreateBox("neck", { width: neckWidth, height: neckHeight, depth: neckDepth }, this.scene);
    neck.position.set(0, neckY - bodyY, 0); // Local relative to body center
    neck.parent = body;
    neck.material = skinMat;
    this.shadowGenerator.addShadowCaster(neck);

    // Head (Skin colored) (Parented to neck)
    const head = MeshBuilder.CreateBox("head", { width: headSize, height: headSize, depth: headSize }, this.scene);
    head.position.set(0, headY - neckY, 0); // Local relative to neck center
    head.parent = neck;
    head.material = skinMat;
    this.shadowGenerator.addShadowCaster(head);

    // 3D Eyes (Sclera white + pupil dark blue)
    const scleraW = 0.07;
    const scleraH = 0.07;
    const pupilW = 0.035;
    const pupilH = 0.07;
    const eyeZ = headSize / 2;
    const eyeX = isFemale ? 0.08 : 0.09;
    const eyeY = isFemale ? 0.01 : 0.02;

    // Left Eye
    const leftSclera = MeshBuilder.CreateBox("leftSclera", { width: scleraW, height: scleraH, depth: 0.02 }, this.scene);
    leftSclera.position.set(-eyeX, eyeY, eyeZ);
    leftSclera.parent = head;
    leftSclera.material = whiteMat;

    const leftPupil = MeshBuilder.CreateBox("leftPupil", { width: pupilW, height: pupilH, depth: 0.02 }, this.scene);
    leftPupil.position.set(-eyeX + 0.015, eyeY, eyeZ + 0.005);
    leftPupil.parent = head;
    leftPupil.material = eyeMat;

    // Right Eye
    const rightSclera = MeshBuilder.CreateBox("rightSclera", { width: scleraW, height: scleraH, depth: 0.02 }, this.scene);
    rightSclera.position.set(eyeX, eyeY, eyeZ);
    rightSclera.parent = head;
    rightSclera.material = whiteMat;

    const rightPupil = MeshBuilder.CreateBox("rightPupil", { width: pupilW, height: pupilH, depth: 0.02 }, this.scene);
    rightPupil.position.set(eyeX + 0.015, eyeY, eyeZ + 0.005);
    rightPupil.parent = head;
    rightPupil.material = eyeMat;

    // Mouth
    const mouthW = isFemale ? 0.07 : 0.08;
    const mouthY = isFemale ? -0.08 : -0.09;
    const mouth = MeshBuilder.CreateBox("mouth", { width: mouthW, height: 0.03, depth: 0.02 }, this.scene);
    mouth.position.set(0, mouthY, eyeZ);
    mouth.parent = head;
    mouth.material = mouthMat;

    // Hair - blocky style
    let hairTop: Mesh;
    let hairBack: Mesh;
    let hairLeft: Mesh;
    let hairRight: Mesh;

    if (isFemale) {
      // Female: Full, long hair bob
      hairTop = MeshBuilder.CreateBox("hairTop", { width: 0.42, height: 0.12, depth: 0.42 }, this.scene);
      hairTop.position.set(0, 0.20, -0.01);
      
      hairBack = MeshBuilder.CreateBox("hairBack", { width: 0.42, height: 0.32, depth: 0.1 }, this.scene);
      hairBack.position.set(0, -0.01, -0.15); // Shifted up to overlap hairTop bottom (0.14)
      
      hairLeft = MeshBuilder.CreateBox("hairLeft", { width: 0.08, height: 0.28, depth: 0.34 }, this.scene);
      hairLeft.position.set(-0.17, 0.01, -0.02); // Shifted up to overlap hairTop bottom (0.14)
      
      hairRight = MeshBuilder.CreateBox("hairRight", { width: 0.08, height: 0.28, depth: 0.34 }, this.scene);
      hairRight.position.set(0.17, 0.01, -0.02); // Shifted up to overlap hairTop bottom (0.14)
    } else {
      // Male: Neat, short crop haircut
      hairTop = MeshBuilder.CreateBox("hairTop", { width: 0.46, height: 0.1, depth: 0.46 }, this.scene);
      hairTop.position.set(0, 0.23, -0.01);
      
      hairBack = MeshBuilder.CreateBox("hairBack", { width: 0.46, height: 0.22, depth: 0.1 }, this.scene);
      hairBack.position.set(0, 0.09, -0.17); // Shifted up slightly to overlap hairTop bottom (0.18)
      
      hairLeft = MeshBuilder.CreateBox("hairLeft", { width: 0.06, height: 0.18, depth: 0.32 }, this.scene);
      hairLeft.position.set(-0.21, 0.10, -0.03); // Shifted up slightly to overlap hairTop bottom (0.18)
      
      hairRight = MeshBuilder.CreateBox("hairRight", { width: 0.06, height: 0.18, depth: 0.32 }, this.scene);
      hairRight.position.set(0.21, 0.10, -0.03); // Shifted up slightly to overlap hairTop bottom (0.18)
    }

    hairTop.parent = head;
    hairTop.material = hairMat;
    this.shadowGenerator.addShadowCaster(hairTop);

    hairBack.parent = head;
    hairBack.material = hairMat;
    this.shadowGenerator.addShadowCaster(hairBack);

    hairLeft.parent = head;
    hairLeft.material = hairMat;
    this.shadowGenerator.addShadowCaster(hairLeft);

    hairRight.parent = head;
    hairRight.material = hairMat;
    this.shadowGenerator.addShadowCaster(hairRight);

    // Gender hair details/accessories
    if (isFemale) {
      // Side pigtails
      const leftPigtail = MeshBuilder.CreateBox("leftPigtail", { width: 0.09, height: 0.24, depth: 0.09 }, this.scene);
      leftPigtail.position.set(-0.22, -0.10, -0.04);
      leftPigtail.parent = head;
      leftPigtail.material = hairMat;
      this.shadowGenerator.addShadowCaster(leftPigtail);

      const rightPigtail = MeshBuilder.CreateBox("rightPigtail", { width: 0.09, height: 0.24, depth: 0.09 }, this.scene);
      rightPigtail.position.set(0.22, -0.10, -0.04);
      rightPigtail.parent = head;
      rightPigtail.material = hairMat;
      this.shadowGenerator.addShadowCaster(rightPigtail);

      // Hair bows (neon white bows holding the pigtails)
      const leftBow = MeshBuilder.CreateBox("leftBow", { width: 0.06, height: 0.06, depth: 0.1 }, this.scene);
      leftBow.position.set(-0.21, 0.03, -0.04);
      leftBow.parent = head;
      leftBow.material = whiteMat;

      const rightBow = MeshBuilder.CreateBox("rightBow", { width: 0.06, height: 0.06, depth: 0.1 }, this.scene);
      rightBow.position.set(0.21, 0.03, -0.04);
      rightBow.parent = head;
      rightBow.material = whiteMat;
    } else {
      // Male hair fringe (front crop)
      const hairFringe = MeshBuilder.CreateBox("hairFringe", { width: 0.42, height: 0.08, depth: 0.06 }, this.scene);
      hairFringe.position.set(0, 0.15, eyeZ + 0.005); // covering forehead joint perfectly
      hairFringe.parent = head;
      hairFringe.material = hairMat;
      this.shadowGenerator.addShadowCaster(hairFringe);
    }

    // Limbs with joint pivots! (Parented to body to prevent disconnection during walk bob/tilt)
    const armX = isFemale ? 0.24 : 0.30;
    const sleeveW = isFemale ? 0.09 : 0.11;
    const sleeveH = isFemale ? 0.26 : 0.30;
    const handW = isFemale ? 0.07 : 0.09;
    const handH = isFemale ? 0.32 : 0.34;
    
    // Left Arm Pivot Node
    const leftArmPivot = new TransformNode(`leftArmPivot_${sessionId}`, this.scene);
    leftArmPivot.position.set(-armX, shoulderY - bodyY, 0); // shoulder height relative to body center
    leftArmPivot.parent = body;

    // Left Arm Upper (Sleeve)
    const leftSleeve = MeshBuilder.CreateBox("leftSleeve", { width: sleeveW, height: sleeveH, depth: sleeveW }, this.scene);
    leftSleeve.position.set(0, -sleeveH / 2, 0);
    leftSleeve.parent = leftArmPivot;
    leftSleeve.material = clothingMat;
    this.shadowGenerator.addShadowCaster(leftSleeve);

    // Left Arm Lower (Hand)
    const leftHand = MeshBuilder.CreateBox("leftHand", { width: handW, height: handH, depth: handW }, this.scene);
    leftHand.position.set(0, -sleeveH - handH / 2, 0);
    leftHand.parent = leftArmPivot;
    leftHand.material = skinMat;
    this.shadowGenerator.addShadowCaster(leftHand);

    // Right Arm Pivot Node
    const rightArmPivot = new TransformNode(`rightArmPivot_${sessionId}`, this.scene);
    rightArmPivot.position.set(armX, shoulderY - bodyY, 0); // shoulder height relative to body center
    rightArmPivot.parent = body;

    // Right Arm Upper (Sleeve)
    const rightSleeve = MeshBuilder.CreateBox("rightSleeve", { width: sleeveW, height: sleeveH, depth: sleeveW }, this.scene);
    rightSleeve.position.set(0, -sleeveH / 2, 0);
    rightSleeve.parent = rightArmPivot;
    rightSleeve.material = clothingMat;
    this.shadowGenerator.addShadowCaster(rightSleeve);

    // Right Arm Lower (Hand)
    const rightHand = MeshBuilder.CreateBox("rightHand", { width: handW, height: handH, depth: handW }, this.scene);
    rightHand.position.set(0, -sleeveH - handH / 2, 0);
    rightHand.parent = rightArmPivot;
    rightHand.material = skinMat;
    this.shadowGenerator.addShadowCaster(rightHand);

    const legX = isFemale ? 0.11 : 0.14;
    const pantsW = isFemale ? 0.11 : 0.14;
    const pantsH = isFemale ? 0.48 : 0.52;
    const footW = isFemale ? 0.10 : 0.13;
    const footH = isFemale ? 0.16 : 0.18;
    const footD = isFemale ? 0.17 : 0.20;

    // Left Leg Pivot Node
    const leftLegPivot = new TransformNode(`leftLegPivot_${sessionId}`, this.scene);
    leftLegPivot.position.set(-legX, legY - bodyY, 0); // hip height relative to body center
    leftLegPivot.parent = body;

    // Left Leg Upper (Pants/shorts)
    const leftPants = MeshBuilder.CreateBox("leftPants", { width: pantsW, height: pantsH, depth: pantsW }, this.scene);
    leftPants.position.set(0, -pantsH / 2, 0);
    leftPants.parent = leftLegPivot;
    leftPants.material = pantsMat;
    this.shadowGenerator.addShadowCaster(leftPants);

    // Left Foot/Shoe (facing slightly forward)
    const leftFoot = MeshBuilder.CreateBox("leftFoot", { width: footW, height: footH, depth: footD }, this.scene);
    leftFoot.position.set(0, -pantsH - footH / 2, 0.015);
    leftFoot.parent = leftLegPivot;
    leftFoot.material = shoeMat;
    this.shadowGenerator.addShadowCaster(leftFoot);

    // Right Leg Pivot Node
    const rightLegPivot = new TransformNode(`rightLegPivot_${sessionId}`, this.scene);
    rightLegPivot.position.set(legX, legY - bodyY, 0); // hip height relative to body center
    rightLegPivot.parent = body;

    // Right Leg Upper (Pants/shorts)
    const rightPants = MeshBuilder.CreateBox("rightPants", { width: pantsW, height: pantsH, depth: pantsW }, this.scene);
    rightPants.position.set(0, -pantsH / 2, 0);
    rightPants.parent = rightLegPivot;
    rightPants.material = pantsMat;
    this.shadowGenerator.addShadowCaster(rightPants);

    // Right Foot/Shoe (facing slightly forward)
    const rightFoot = MeshBuilder.CreateBox("rightFoot", { width: footW, height: footH, depth: footD }, this.scene);
    rightFoot.position.set(0, -pantsH - footH / 2, 0.015);
    rightFoot.parent = rightLegPivot;
    rightFoot.material = shoeMat;
    this.shadowGenerator.addShadowCaster(rightFoot);

    // Build floating nameplate billboard (pure CSS billboard isn't needed, we can draw a canvas text block or simple mesh)
    const namePlate = MeshBuilder.CreatePlane("namePlate", { width: 1.6, height: 0.4 }, this.scene);
    namePlate.position.set(0, headSize / 2 + 0.25, 0); // Local to head top
    namePlate.parent = head;
    namePlate.billboardMode = Mesh.BILLBOARDMODE_ALL;
    
    // High-resolution texture to prevent blurriness when zooming in
    const dynamicTexture = new DynamicTexture("nameTexture", { width: 512, height: 128 }, this.scene, true);
    dynamicTexture.hasAlpha = true;
    
    const textMat = new StandardMaterial("nameMat", this.scene);
    textMat.diffuseTexture = dynamicTexture;
    textMat.emissiveTexture = dynamicTexture;
    textMat.disableLighting = true; // Self-illuminated to prevent shading/darkness
    textMat.backFaceCulling = false;
    namePlate.material = textMat;

    const ctx = dynamicTexture.getContext() as any;
    ctx.clearRect(0, 0, 512, 128);
    ctx.font = "bold 56px 'Outfit', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    
    // Draw thick black border outline
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 12;
    ctx.lineJoin = "round";
    ctx.strokeText(player.name, 256, 64);
    
    // Draw clean white text fill
    ctx.fillStyle = "#ffffff";
    ctx.fillText(player.name, 256, 64);
    
    dynamicTexture.update();

    // Setup visual state updates
    const avatar: ClientAvatar = {
      root,
      head,
      body,
      leftArm: leftArmPivot,
      rightArm: rightArmPivot,
      leftLeg: leftLegPivot,
      rightLeg: rightLegPivot,
      targetPosition: new Vector3(player.x, player.y, player.z),
      targetYaw: player.yaw,
      nameTag: namePlate,
      defaultBodyY,
      defaultHeadY,
      walkWeight: 0
    };

    this.avatars.set(sessionId, avatar);

    if (isMe) {
      this.predictedPosition.set(player.x, player.y, player.z);
    }

    // Bind real-time change listener to schema updates
    (player as any).onChange(() => {
      if (isMe) {
        const serverPos = new Vector3(player.x, player.y, player.z);
        const dist = Vector3.Distance(this.predictedPosition, serverPos);
        
        if (dist > 1.2) {
          // Hard snap on large lag spike/teleport
          this.predictedPosition.copyFrom(serverPos);
        } else if (dist > 0.01) {
          // Distance-adaptive correction: gentle for small deviations (avoids
          // jitter during camera-rotate-while-strafing), stronger for large ones
          const blendFactor = Math.min(0.3, 0.05 + dist * 0.4);
          this.predictedPosition = Vector3.Lerp(this.predictedPosition, serverPos, blendFactor);
        }
        // Do NOT apply server yaw to local avatar — the client prediction
        // computes targetYaw from the live camera angle every frame.
        // Using the server's stale yaw here causes spin-and-snap artifacts
        // when the camera is rotating while the player is moving.
      } else {
        avatar.targetPosition.set(player.x, player.y, player.z);
        avatar.targetYaw = player.yaw;
      }
    });
  }

  private removePlayerAvatar(sessionId: string): void {
    const avatar = this.avatars.get(sessionId);
    if (avatar) {
      // Recursively dispose mesh
      avatar.root.dispose();
      this.avatars.delete(sessionId);
    }
  }

  private tick(): void {
    const dt = this.engine.getDeltaTime() / 1000;
    this.animationTime += dt * 4;
    const time = this.animationTime;

    // 1. Calculate local client-side prediction for smooth movement response
    if (this.room) {
      const myAvatar = this.avatars.get(this.room.sessionId);
      if (myAvatar) {
        let inputX = 0;
        let inputZ = 0;
        if (this.keysPressed.w) inputZ += 1;
        if (this.keysPressed.s) inputZ -= 1;
        if (this.keysPressed.a) inputX -= 1;
        if (this.keysPressed.d) inputX += 1;

        if (inputX !== 0 || inputZ !== 0) {
          this.sendInputToServer(); // Update server if camera rotates while walking
          
          // Movement relative to current camera yaw angle
          const cameraYaw = -this.camera.alpha - Math.PI / 2;
          const fwdX = Math.sin(cameraYaw);
          const fwdZ = Math.cos(cameraYaw);
          const rgtX = Math.cos(cameraYaw);
          const rgtZ = -Math.sin(cameraYaw);

          let dx = fwdX * inputZ + rgtX * inputX;
          let dz = fwdZ * inputZ + rgtZ * inputX;

          const length = Math.sqrt(dx * dx + dz * dz);
          if (length > 0) {
            dx /= length;
            dz /= length;
            myAvatar.targetYaw = Math.atan2(dx, dz);
          }

          const speed = 6.0; // Same speed limit as server
          const newX = this.predictedPosition.x + dx * speed * dt;
          const newZ = this.predictedPosition.z + dz * speed * dt;

          if (!this.collidesWithWorld(newX, newZ)) {
            this.predictedPosition.x = newX;
            this.predictedPosition.z = newZ;
          } else {
            // Try sliding along X
            if (!this.collidesWithWorld(newX, this.predictedPosition.z)) {
              this.predictedPosition.x = newX;
            }
            // Try sliding along Z
            else if (!this.collidesWithWorld(this.predictedPosition.x, newZ)) {
              this.predictedPosition.z = newZ;
            }
          }
        }
      }
    }

    // 2. Render-loop animations and interpolation
    // GPU texture panning — time already runs at 4× real seconds
    // Pool: very gentle diagonal drift (~0.06 wraps/real-sec)
    if (this.poolWaterTex) {
      this.poolWaterTex.uOffset = (time * 0.012) % 1.0;
      this.poolWaterTex.vOffset = (time * 0.008) % 1.0;
    }
    if (this.poolWaterTex2) {
      this.poolWaterTex2.uOffset = -(time * 0.008) % 1.0;
      this.poolWaterTex2.vOffset = (time * 0.012) % 1.0;
    }

    this.avatars.forEach((avatar, sessionId) => {
      const isMe = this.room && sessionId === this.room.sessionId;
      
      // Butter smooth frame-rate independent LERP of position
      if (isMe) {
        const lerpFactor = 1.0 - Math.exp(-22 * dt);
        avatar.root.position = Vector3.Lerp(avatar.root.position, this.predictedPosition, lerpFactor);
      } else {
        const remoteLerpFactor = 1.0 - Math.exp(-15 * dt);
        avatar.root.position = Vector3.Lerp(avatar.root.position, avatar.targetPosition, remoteLerpFactor);
      }
      
      // Interpolate yaw angle smoothly (frame-rate independent, shortest-path in radians)
      const yawLerpFactor = 1.0 - Math.exp(-18 * dt);
      let yawDiff = avatar.targetYaw - avatar.root.rotation.y;
      // Normalize to [-PI, PI] so we always take the shortest rotation path
      yawDiff = ((yawDiff + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
      avatar.root.rotation.y += yawDiff * yawLerpFactor;

      // Check walk animation velocity
      const targetPos = isMe ? this.predictedPosition : avatar.targetPosition;
      const velocity = Vector3.Distance(avatar.root.position, targetPos);
      const isMoving = velocity > 0.03;

      // Smoothly blend walkWeight: towards 1.0 when moving, 0.0 when idle (speed 8.5 for fast response)
      const weightTarget = isMoving ? 1.0 : 0.0;
      const weightLerp = 1.0 - Math.exp(-8.5 * dt);
      avatar.walkWeight = Scalar.Lerp(avatar.walkWeight, weightTarget, weightLerp);

      // --- 1. Swings & Rotations ---
      // Walk swing targets
      const leftLegWalk = Math.sin(time * 3) * 0.6;
      const rightLegWalk = -Math.sin(time * 3) * 0.6;
      const leftArmWalk = -Math.sin(time * 3) * 0.5;
      const rightArmWalk = Math.sin(time * 3) * 0.5;
      const leftArmOutwardWalk = -Math.abs(Math.sin(time * 3)) * 0.08 - 0.05;
      const rightArmOutwardWalk = Math.abs(Math.sin(time * 3)) * 0.08 + 0.05;

      // Idle swing targets (soft breathing drift)
      const breathingFactor = Math.sin(time * 1.5);
      const leftArmIdle = breathingFactor * 0.04;
      const rightArmIdle = -breathingFactor * 0.04;
      const leftArmOutwardIdle = -0.05;
      const rightArmOutwardIdle = 0.05;

      // Blend limbs dynamically based on walkWeight
      avatar.leftLeg.rotation.x = leftLegWalk * avatar.walkWeight;
      avatar.rightLeg.rotation.x = rightLegWalk * avatar.walkWeight;
      
      avatar.leftArm.rotation.x = leftArmWalk * avatar.walkWeight + leftArmIdle * (1.0 - avatar.walkWeight);
      avatar.rightArm.rotation.x = rightArmWalk * avatar.walkWeight + rightArmIdle * (1.0 - avatar.walkWeight);
      avatar.leftArm.rotation.z = leftArmOutwardWalk * avatar.walkWeight + leftArmOutwardIdle * (1.0 - avatar.walkWeight);
      avatar.rightArm.rotation.z = rightArmOutwardWalk * avatar.walkWeight + rightArmOutwardIdle * (1.0 - avatar.walkWeight);

      // --- 2. Body position Y (bobbing vs breathing) ---
      // Bob Y amplitude: 0.04, breathing Y amplitude: 0.005
      const bobY = Math.abs(Math.sin(time * 6)) * 0.04;
      const breathY = breathingFactor * 0.005;
      avatar.body.position.y = avatar.defaultBodyY + bobY * avatar.walkWeight + breathY * (1.0 - avatar.walkWeight);

      // --- 3. Body rotation (forward tilt & roll) ---
      const bodyTiltX = 0.08 * avatar.walkWeight;
      const bodySwayZ = (Math.sin(time * 3) * 0.04) * avatar.walkWeight;
      avatar.body.rotation.x = bodyTiltX;
      avatar.body.rotation.z = bodySwayZ;

      // --- 4. Body squash & stretch (scaling) ---
      const squashY = 1.0 + (breathingFactor * 0.015) * (1.0 - avatar.walkWeight);
      const squashXZ = 1.0 - (breathingFactor * 0.01) * (1.0 - avatar.walkWeight);
      avatar.body.scaling.set(squashXZ, squashY, squashXZ);

      // --- 5. Head rotation & position Y ---
      const defaultHeadLocalY = avatar.defaultHeadY === 1.23 ? 0.26 : 0.24;
      avatar.head.position.y = defaultHeadLocalY;
      
      avatar.head.rotation.z = (Math.sin(time * 3) * 0.03) * avatar.walkWeight;
      avatar.head.rotation.x = (Math.sin(time * 6) * 0.02) * avatar.walkWeight;
    });

    // 3. Align camera pivot with current player avatar
    if (this.room) {
      const myAvatar = this.avatars.get(this.room.sessionId);
      if (myAvatar) {
        const targetNeck = myAvatar.root.position.clone();
        targetNeck.y += myAvatar.defaultHeadY; // Dynamic head level height
        const cameraLerp = 1.0 - Math.exp(-24 * dt);
        this.cameraPivot.position = Vector3.Lerp(this.cameraPivot.position, targetNeck, cameraLerp);
      }
    }
  }

  private isRoadCell(gx: number, gz: number): boolean {
    // North Road
    if (gx >= -1 && gx <= 1 && gz >= 4 && gz <= 27) return true;
    // South Road
    if (gx >= -1 && gx <= 1 && gz >= -27 && gz <= -4) return true;
    // East Road
    if (gz >= -1 && gz <= 1 && gx >= 4 && gx <= 27) return true;
    // West Road
    if (gz >= -1 && gz <= 1 && gx >= -27 && gx <= -4) return true;

    // Symmetrical vertical branch paths connecting NE, NW, SE, SW houses
    // NE & NW Paths: gx in [13, 15] / [-15, -13] and gz in [2, 10]
    if ((gx >= 13 && gx <= 15 && gz >= 2 && gz <= 10) || (gx >= -15 && gx <= -13 && gz >= 2 && gz <= 10)) return true;
    // SE & SW Paths: gx in [13, 15] / [-15, -13] and gz in [-10, -2]
    if ((gx >= 13 && gx <= 15 && gz >= -10 && gz <= -2) || (gx >= -15 && gx <= -13 && gz >= -10 && gz <= -2)) return true;

    // Doorway paths
    if (gx === 14 && gz === 11) return true;
    if (gx === -14 && gz === 11) return true;
    if (gx === 14 && gz === -11) return true;
    if (gx === -14 && gz === -11) return true;

    return false;
  }

  private isBuildingFloorCell(gx: number, gz: number): boolean {
    if (gx >= 11 && gx <= 17 && gz >= 11 && gz <= 17) return true;
    if (gx >= -17 && gx <= -11 && gz >= 11 && gz <= 17) return true;
    if (gx >= 11 && gx <= 17 && gz >= -17 && gz <= -11) return true;
    if (gx >= -17 && gx <= -11 && gz >= -17 && gz <= -11) return true;
    return false;
  }

  private isCellSolid(gx: number, gz: number): boolean {
    // 1. Fountain (7x7 center: gx and gz from -3 to 3)
    if (gx >= -3 && gx <= 3 && gz >= -3 && gz <= 3) {
      return true;
    }

    // 2. NE Building (center gx=14, gz=14)
    if (gx >= 11 && gx <= 17 && gz >= 11 && gz <= 17) {
      if (gx === 14 && gz === 11) return false; // Doorway on South side
      if (gx >= 12 && gx <= 16 && gz >= 12 && gz <= 16) return false; // Interior
      return true; // Wall
    }

    // 3. NW Building (center gx=-14, gz=14)
    if (gx >= -17 && gx <= -11 && gz >= 11 && gz <= 17) {
      if (gx === -14 && gz === 11) return false; // Doorway on South side
      if (gx >= -16 && gx <= -12 && gz >= 12 && gz <= 16) return false; // Interior
      return true; // Wall
    }

    // 4. SE Building (center gx=14, gz=-14)
    if (gx >= 11 && gx <= 17 && gz >= -17 && gz <= -11) {
      if (gx === 14 && gz === -11) return false; // Doorway on North side
      if (gx >= 12 && gx <= 16 && gz >= -16 && gz <= -12) return false; // Interior
      return true; // Wall
    }

    // 5. SW Building (center gx=-14, gz=-14)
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
