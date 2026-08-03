import * as THREE from 'three';
import type { TerrainSampler, TrackSample, VehicleState } from '../types/contracts';

export interface CheckpointDefinition {
  index: number;
  distance: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  gateHalfWidth: number;
}

export class CheckpointTracker {
  completedCount = 0;
  lastRouteDistance = 0;
  missedCheckpoint = false;
  lastPassedIndex = -1;
  readonly splitTimes: Float64Array;

  constructor(checkpointCount: number) {
    this.splitTimes = new Float64Array(checkpointCount);
    this.reset(0);
  }

  reset(routeDistance: number): void {
    this.completedCount = 0;
    this.lastRouteDistance = routeDistance;
    this.missedCheckpoint = false;
    this.lastPassedIndex = -1;
    this.splitTimes.fill(Number.NaN);
  }
}

export interface CheckpointUpdate {
  passedIndex: number;
  splitTime: number;
  newlyMissed: boolean;
}

export interface CheckpointSystemOptions {
  checkpointCount?: number;
  distances?: readonly number[];
  crossingDepth?: number;
  maximumSingleTickAdvance?: number;
}

/** Ordered route gates shared by HUD, world visuals, AI context, and validation. */
export class CheckpointSystem {
  readonly checkpoints: readonly CheckpointDefinition[];
  private readonly crossingDepth: number;
  private readonly maximumSingleTickAdvance: number;

  constructor(terrain: TerrainSampler, options: CheckpointSystemOptions = {}) {
    const distances = buildDistances(
      terrain.routeLength,
      options.distances,
      options.checkpointCount ?? 11,
    );
    const checkpoints: CheckpointDefinition[] = [];
    const position = new THREE.Vector3();
    for (let index = 0; index < distances.length; index += 1) {
      const distance = distances[index]!;
      terrain.sampleRoute(distance, 0, position);
      const track = terrain.sampleTrackData(position.x, position.z, distance);
      checkpoints.push({
        index,
        distance,
        position: position.clone(),
        tangent: terrain.sampleRouteTangent(distance, new THREE.Vector3()).normalize(),
        gateHalfWidth: Math.max(3.5, track.width * 0.54),
      });
    }
    this.checkpoints = checkpoints;
    this.crossingDepth = options.crossingDepth ?? 4;
    this.maximumSingleTickAdvance = options.maximumSingleTickAdvance ?? 40;
  }

  createTracker(initialRouteDistance = 0): CheckpointTracker {
    const tracker = new CheckpointTracker(this.checkpoints.length);
    tracker.reset(initialRouteDistance);
    return tracker;
  }

  update(
    state: VehicleState,
    track: TrackSample,
    tracker: CheckpointTracker,
    raceTime: number,
    output: CheckpointUpdate,
  ): void {
    output.passedIndex = -1;
    output.splitTime = Number.NaN;
    output.newlyMissed = false;
    if (tracker.completedCount >= this.checkpoints.length) {
      tracker.lastRouteDistance = state.routeDistance;
      return;
    }

    const checkpoint = this.checkpoints[tracker.completedCount]!;
    const routeDelta = state.routeDistance - tracker.lastRouteDistance;
    const crossedDistance = tracker.lastRouteDistance < checkpoint.distance
      && state.routeDistance >= checkpoint.distance;
    const withinDepth = Math.abs(state.routeDistance - checkpoint.distance) <= this.crossingDepth;
    const withinGate = Math.abs(track.lateralOffset) <= checkpoint.gateHalfWidth;
    const movingForward = routeDelta > -0.04 && !state.wrongWay;
    const plausibleAdvance = routeDelta <= this.maximumSingleTickAdvance;

    if ((crossedDistance || withinDepth) && withinGate && movingForward && plausibleAdvance) {
      tracker.splitTimes[tracker.completedCount] = raceTime;
      tracker.lastPassedIndex = tracker.completedCount;
      tracker.completedCount += 1;
      tracker.missedCheckpoint = false;
      output.passedIndex = tracker.lastPassedIndex;
      output.splitTime = raceTime;
    } else if (state.routeDistance > checkpoint.distance + this.crossingDepth * 2.5) {
      if (!tracker.missedCheckpoint) output.newlyMissed = true;
      tracker.missedCheckpoint = true;
    }

    // Returning behind the missed gate arms it again; later gates remain locked.
    if (tracker.missedCheckpoint && state.routeDistance < checkpoint.distance - this.crossingDepth) {
      tracker.missedCheckpoint = false;
    }
    tracker.lastRouteDistance = state.routeDistance;
  }
}

function buildDistances(
  routeLength: number,
  requested: readonly number[] | undefined,
  count: number,
): number[] {
  if (requested && requested.length > 0) {
    const result = requested
      .filter((distance) => Number.isFinite(distance) && distance > 2 && distance < routeLength - 2)
      .slice()
      .sort((first, second) => first - second);
    if (result.length > 0) return result;
  }

  const safeCount = Math.max(1, Math.floor(count));
  const result: number[] = [];
  for (let index = 0; index < safeCount; index += 1) {
    result.push(routeLength * (index + 1) / (safeCount + 1));
  }
  return result;
}

