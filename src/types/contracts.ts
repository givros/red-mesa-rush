import type * as THREE from 'three';

export type SurfaceType = 'gravel' | 'sand' | 'mud' | 'rock' | 'water';

export type TrackSectionId =
  | 'plateau'
  | 'descent'
  | 'switchbacks'
  | 'rock-split'
  | 'river'
  | 'floodplain'
  | 'sand-wash'
  | 'quarry'
  | 'ridge'
  | 'outpost';

export type GamePhase = 'title' | 'intro' | 'countdown' | 'racing' | 'paused' | 'finished';

export interface SurfaceDefinition {
  type: SurfaceType;
  grip: number;
  lateralGrip: number;
  rollingResistance: number;
  suspensionRoughness: number;
  wetness: number;
  waterDepth: number;
  dust: number;
}

export interface TrackSample {
  distance: number;
  normalizedDistance: number;
  center: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  width: number;
  lateralOffset: number;
  section: TrackSectionId;
  surface: SurfaceType;
}

export interface TerrainSample {
  height: number;
  normal: THREE.Vector3;
  slope: number;
  surface: SurfaceDefinition;
  track: TrackSample;
  nearbyObstacleDistance: number;
}

export interface TerrainSampler {
  readonly routeLength: number;
  sampleHeight(x: number, z: number): number;
  sampleNormal(x: number, z: number, target?: THREE.Vector3): THREE.Vector3;
  sampleSurface(x: number, z: number): SurfaceDefinition;
  sampleWaterDepth(x: number, z: number): number;
  sampleTrackData(x: number, z: number, hintDistance?: number): TrackSample;
  sampleAt(x: number, z: number, hintDistance?: number): TerrainSample;
  sampleRoute(distance: number, lateralOffset?: number, target?: THREE.Vector3): THREE.Vector3;
  sampleRouteTangent(distance: number, target?: THREE.Vector3): THREE.Vector3;
}

export interface WheelState {
  localPosition: THREE.Vector3;
  contactPoint: THREE.Vector3;
  contactNormal: THREE.Vector3;
  compression: number;
  compressionVelocity: number;
  grounded: boolean;
  surface: SurfaceType;
  longitudinalSlip: number;
  lateralSlip: number;
  rotation: number;
  steeringAngle: number;
  driveTorque: number;
  brakeForce: number;
}

export interface VehicleState {
  id: string;
  name: string;
  isPlayer: boolean;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  velocity: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  forwardSpeed: number;
  speedKph: number;
  yaw: number;
  pitch: number;
  roll: number;
  rpm: number;
  gear: number;
  wheelStates: WheelState[];
  currentSurface: SurfaceType;
  routeProgress: number;
  routeDistance: number;
  airborne: boolean;
  landingForce: number;
  impactForce: number;
  damage: number;
  wrongWay: boolean;
  finished: boolean;
  finishTime: number | null;
}

export interface VehicleTuning {
  wheelbase: number;
  trackWidth: number;
  rideHeight: number;
  suspensionTravel: number;
  spring: number;
  damper: number;
  antiRoll: number;
  mass: number;
  engineForce: number;
  brakeForce: number;
  maxSpeed: number;
  steeringRate: number;
  highSpeedSteering: number;
  handbrakeGrip: number;
  drag: number;
}

export interface ControlIntent {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
  recover: boolean;
}

export interface RaceProgress {
  checkpointIndex: number;
  checkpointCount: number;
  normalizedStageProgress: number;
  racePosition: number;
  splitTime: number | null;
  gapToNearest: number;
  finished: boolean;
  invalidDirection: boolean;
}

export interface RaceResult {
  vehicleId: string;
  name: string;
  placement: number;
  time: number;
  bestTime?: number;
  crashCount: number;
  cleanDriving: boolean;
}

export type QualityPreset = 'low' | 'medium' | 'high';

export interface QualitySettings {
  preset: QualityPreset;
  pixelRatio: number;
  shadowResolution: number;
  terrainLOD: number;
  foliageDensity: number;
  particleDensity: number;
  postProcessingScale: number;
  edgePassEnabled: boolean;
}

export interface FrameMetrics {
  fps: number;
  averageFrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
  frameSamples: number;
}

export interface GameDiagnostics {
  frame: number;
  phase: GamePhase;
  raceTime: number;
  countdown: number;
  section: TrackSectionId;
  checkpoint: number;
  checkpointCount: number;
  position: number;
  vehicles: Array<{
    id: string;
    progress: number;
    speedKph: number;
    surface: SurfaceType;
    airborne: boolean;
  }>;
  player: {
    position: { x: number; y: number; z: number };
    speedKph: number;
    progress: number;
    routeDistance: number;
    lateralOffset: number;
    headingAlignment: number;
    surface: SurfaceType;
    wrongWay: boolean;
  };
  renderer: {
    calls: number;
    triangles: number;
    geometries: number;
    textures: number;
    pipeline: {
      enabled: boolean;
      passes: number;
      renderTargetWidth: number;
      renderTargetHeight: number;
      postProcessingScale: number;
      normalAwareEdges: boolean;
      atmosphereSteps: number;
    };
  };
  physics: {
    engine: 'custom-arcade-4wheel';
    timestep: number;
    bodies: number;
    wheelContacts: number;
  };
  quality: QualitySettings;
  metrics: FrameMetrics;
  canvas: {
    clientWidth: number;
    clientHeight: number;
    width: number;
    height: number;
    dpr: number;
    deviceDpr: number;
  };
}

export interface RallyDebugApi {
  startRace(): void;
  restart(): void;
  pause(): void;
  setAutopilot(enabled: boolean): void;
  teleport(section: TrackSectionId, sectionInset?: number): void;
  setSpeed(speedKph: number): void;
  triggerJump(): void;
  triggerCollision(): void;
  forceSurface(surface: SurfaceType | null): void;
  bunchOpponents(): void;
  finishRace(): void;
  simulatePhysicalRace(maxRaceSeconds?: number): {
    completed: boolean;
    simulatedSeconds: number;
    steps: number;
    racers: Array<{
      id: string;
      finished: boolean;
      finishTime: number | null;
      routeDistance: number;
      checkpoint: number;
      checkpointCount: number;
      placement: number;
      wrongWay: boolean;
    }>;
  };
  setCamera(mode: 'chase' | 'hood' | 'cinematic'): void;
  inspectCamera(): {
    camera: { x: number; y: number; z: number };
    player: { x: number; y: number; z: number };
    blockers: Array<{ name: string; parent: string; distance: number }>;
  };
  setQuality(preset: QualityPreset): void;
  getState(): GameDiagnostics | undefined;
}
