import * as THREE from 'three';
import type {
  ControlIntent,
  TerrainSampler,
  VehicleState,
  VehicleTuning,
  WheelState,
} from '../types/contracts';
import {
  VehiclePhysics,
  type ObstacleCollider,
  type VehicleFrameEvents,
} from './VehiclePhysics';

export const VEHICLE_FIXED_TIMESTEP = 1 / 60;

export interface VehicleDefinition {
  id: string;
  name: string;
  isPlayer: boolean;
  tuning: VehicleTuning;
  wheelRadius: number;
  collisionRadius: number;
  centerOfMassHeight: number;
  weightDistributionFront: number;
  maximumSteeringAngle: number;
  angularInertia: Readonly<{ pitch: number; yaw: number; roll: number }>;
  automaticRecovery?: boolean;
}

export interface VehicleSpawn {
  routeDistance: number;
  lateralOffset?: number;
  yawOffset?: number;
}

const NO_OBSTACLES: readonly ObstacleCollider[] = [];

/**
 * Rendering-independent vehicle model. `advance` owns a 60 Hz accumulator;
 * callers already running a fixed loop can call `stepFixed` directly.
 */
export class Vehicle {
  readonly state: VehicleState;
  readonly events: VehicleFrameEvents;
  readonly definition: VehicleDefinition;

  private readonly physics: VehiclePhysics;
  private accumulator = 0;

  constructor(
    definition: VehicleDefinition,
    terrain: TerrainSampler,
    spawn: VehicleSpawn,
  ) {
    this.definition = definition;
    this.state = createVehicleState(definition);
    this.physics = new VehiclePhysics(this.state, definition, terrain);
    this.events = this.physics.events;
    this.reset(spawn);
  }

  /** Advances by frame delta while preserving deterministic 60 Hz physics. */
  advance(
    deltaSeconds: number,
    intent: Readonly<ControlIntent>,
    obstacles: readonly ObstacleCollider[] = NO_OBSTACLES,
  ): number {
    this.accumulator += Math.min(Math.max(deltaSeconds, 0), 0.1);
    this.physics.beginFrame();
    let steps = 0;
    while (this.accumulator >= VEHICLE_FIXED_TIMESTEP && steps < 6) {
      this.physics.stepFixed(intent, obstacles, true);
      this.accumulator -= VEHICLE_FIXED_TIMESTEP;
      steps += 1;
    }
    return steps;
  }

  /** Runs exactly one deterministic simulation tick. */
  stepFixed(
    intent: Readonly<ControlIntent>,
    obstacles: readonly ObstacleCollider[] = NO_OBSTACLES,
    preserveFrameEvents = false,
  ): void {
    this.physics.stepFixed(intent, obstacles, preserveFrameEvents);
  }

  beginFrameEvents(): void {
    this.physics.beginFrame();
  }

  reset(spawn: VehicleSpawn): void {
    this.accumulator = 0;
    this.physics.reset(spawn);
  }

  recover(): void {
    this.physics.recover();
  }

  /** Race-safe recovery override, used when the next ordered gate was missed. */
  recoverAt(routeDistance: number, lateralOffset = 0): void {
    this.physics.recoverAt(routeDistance, lateralOffset);
  }

  setSpeed(speedKph: number): void {
    this.physics.setForwardSpeed(speedKph / 3.6);
  }

  applyImpulse(impulse: THREE.Vector3, worldPoint?: THREE.Vector3): void {
    this.physics.applyImpulse(impulse, worldPoint);
  }

  translate(x: number, y: number, z: number): void {
    this.state.position.x += x;
    this.state.position.y += y;
    this.state.position.z += z;
  }

  registerImpact(normalizedForce: number): void {
    this.physics.registerImpact(normalizedForce);
  }
}

function createVehicleState(definition: VehicleDefinition): VehicleState {
  const wheelStates: WheelState[] = [];
  const halfWheelbase = definition.tuning.wheelbase * 0.5;
  const halfTrack = definition.tuning.trackWidth * 0.5;
  const positions = [
    [-halfTrack, halfWheelbase],
    [halfTrack, halfWheelbase],
    [-halfTrack, -halfWheelbase],
    [halfTrack, -halfWheelbase],
  ] as const;

  for (let index = 0; index < 4; index += 1) {
    const [x, z] = positions[index]!;
    wheelStates.push({
      localPosition: new THREE.Vector3(x, -definition.tuning.rideHeight, z),
      contactPoint: new THREE.Vector3(),
      contactNormal: new THREE.Vector3(0, 1, 0),
      compression: 0.5,
      compressionVelocity: 0,
      grounded: false,
      surface: 'gravel',
      longitudinalSlip: 0,
      lateralSlip: 0,
      rotation: 0,
      steeringAngle: 0,
      driveTorque: 0,
      brakeForce: 0,
    });
  }

  return {
    id: definition.id,
    name: definition.name,
    isPlayer: definition.isPlayer,
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    velocity: new THREE.Vector3(),
    angularVelocity: new THREE.Vector3(),
    forwardSpeed: 0,
    speedKph: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    rpm: 900,
    gear: 1,
    wheelStates,
    currentSurface: 'gravel',
    routeProgress: 0,
    routeDistance: 0,
    airborne: false,
    landingForce: 0,
    impactForce: 0,
    damage: 0,
    wrongWay: false,
    finished: false,
    finishTime: null,
  };
}
