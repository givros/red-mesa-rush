import type { TerrainSampler, VehicleState } from '../types/contracts';
import type { ObstacleCollider } from '../vehicles/VehiclePhysics';
import { VEHICLE_FIXED_TIMESTEP, Vehicle, type VehicleSpawn } from '../vehicles/Vehicle';
import type { VehicleDefinition } from '../vehicles/Vehicle';
import { AIController } from './AIController';
import type { AIPersonality } from './AIPersonality';
import type { AlternateRacingRoute } from './RacingLine';

export interface AIDriveContext {
  vehicles: readonly VehicleState[];
  player: VehicleState;
  controlsEnabled: boolean;
  /** Optional ordered-gate recovery override supplied by RaceManager. */
  recoveryRouteDistance?: number | null;
}

const NO_OBSTACLES: readonly ObstacleCollider[] = [];

/** Couples an AI decision stream to an ordinary physical Vehicle. */
export class AIRacer {
  readonly vehicle: Vehicle;
  readonly controller: AIController;

  private accumulator = 0;
  private decisionCounter = 0;

  constructor(
    definition: VehicleDefinition,
    personality: AIPersonality,
    terrain: TerrainSampler,
    spawn: VehicleSpawn,
    seed: number,
    alternateRockRoute?: AlternateRacingRoute,
  ) {
    this.vehicle = new Vehicle(definition, terrain, spawn);
    this.controller = new AIController(personality, terrain, seed, alternateRockRoute);
    this.controller.reset(spawn.routeDistance);
  }

  stepFixed(
    context: AIDriveContext,
    obstacles: readonly ObstacleCollider[] = NO_OBSTACLES,
    preserveFrameEvents = false,
  ): void {
    const distanceToPlayer = horizontalDistance(this.vehicle.state, context.player);
    const decisionInterval = distanceToPlayer > 260 ? 4 : distanceToPlayer > 140 ? 3 : distanceToPlayer > 70 ? 2 : 1;
    this.controller.telemetry.decisionInterval = decisionInterval;
    this.decisionCounter += 1;
    if (this.decisionCounter >= decisionInterval) {
      this.controller.update(
        VEHICLE_FIXED_TIMESTEP * this.decisionCounter,
        this.vehicle.state,
        context.vehicles,
        context.player,
        context.controlsEnabled,
      );
      this.decisionCounter = 0;
    }
    let recoveredAtOrderedGate = false;
    if (this.controller.intent.recover && context.recoveryRouteDistance !== null && context.recoveryRouteDistance !== undefined) {
      this.vehicle.recoverAt(context.recoveryRouteDistance, 0);
      this.controller.intent.recover = false;
      recoveredAtOrderedGate = true;
    }
    this.vehicle.stepFixed(this.controller.intent, obstacles, preserveFrameEvents || recoveredAtOrderedGate);
  }

  advance(
    deltaSeconds: number,
    context: AIDriveContext,
    obstacles: readonly ObstacleCollider[] = NO_OBSTACLES,
  ): number {
    this.accumulator += Math.min(Math.max(deltaSeconds, 0), 0.1);
    this.vehicle.beginFrameEvents();
    let steps = 0;
    while (this.accumulator >= VEHICLE_FIXED_TIMESTEP && steps < 6) {
      this.stepFixed(context, obstacles, true);
      this.accumulator -= VEHICLE_FIXED_TIMESTEP;
      steps += 1;
    }
    return steps;
  }

  reset(spawn: VehicleSpawn): void {
    this.accumulator = 0;
    this.decisionCounter = 0;
    this.vehicle.reset(spawn);
    this.controller.reset(spawn.routeDistance);
  }
}

function horizontalDistance(first: VehicleState, second: VehicleState): number {
  return Math.hypot(first.position.x - second.position.x, first.position.z - second.position.z);
}
