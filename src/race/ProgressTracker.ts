import * as THREE from 'three';
import type {
  RaceProgress,
  TerrainSampler,
  VehicleState,
} from '../types/contracts';
import {
  CheckpointSystem,
  type CheckpointUpdate,
  type CheckpointTracker,
} from './CheckpointSystem';

export interface ProgressUpdateEvent {
  vehicleId: string;
  passedCheckpoint: number;
  newlyMissedCheckpoint: boolean;
  newlyFinished: boolean;
}

interface VehicleProgressRecord {
  state: VehicleState;
  progress: RaceProgress;
  checkpoints: CheckpointTracker;
  checkpointUpdate: CheckpointUpdate;
  positionScore: number;
  finishOrder: number;
  finishTime: number;
  crashCount: number;
  wrongWayTime: number;
  lastImpactForce: number;
  startOrder: number;
  nearestGapMetres: number;
}

/** Race-order calculation based on accepted gates first and segment progress second. */
export class ProgressTracker {
  readonly vehicleCount: number;
  private readonly records: VehicleProgressRecord[] = [];
  private readonly recordsById = new Map<string, VehicleProgressRecord>();
  private readonly standingIndices: number[] = [];
  private finishCount = 0;

  constructor(
    private readonly terrain: TerrainSampler,
    readonly checkpointSystem: CheckpointSystem,
    vehicles: readonly VehicleState[],
  ) {
    this.vehicleCount = vehicles.length;
    for (let index = 0; index < vehicles.length; index += 1) {
      const state = vehicles[index]!;
      const record: VehicleProgressRecord = {
        state,
        progress: {
          checkpointIndex: 0,
          checkpointCount: checkpointSystem.checkpoints.length,
          normalizedStageProgress: 0,
          racePosition: index + 1,
          splitTime: null,
          gapToNearest: 0,
          finished: false,
          invalidDirection: false,
        },
        checkpoints: checkpointSystem.createTracker(state.routeDistance),
        checkpointUpdate: { passedIndex: -1, splitTime: Number.NaN, newlyMissed: false },
        positionScore: 0,
        finishOrder: 0,
        finishTime: Number.POSITIVE_INFINITY,
        crashCount: 0,
        wrongWayTime: 0,
        lastImpactForce: 0,
        startOrder: index,
        nearestGapMetres: 0,
      };
      this.records.push(record);
      this.recordsById.set(state.id, record);
      this.standingIndices.push(index);
    }
    this.reset();
  }

  reset(): void {
    this.finishCount = 0;
    for (let index = 0; index < this.records.length; index += 1) {
      const record = this.records[index]!;
      record.checkpoints.reset(record.state.routeDistance);
      record.progress.checkpointIndex = 0;
      record.progress.checkpointCount = this.checkpointSystem.checkpoints.length;
      record.progress.normalizedStageProgress = Math.max(0, record.state.routeDistance / this.terrain.routeLength);
      record.progress.racePosition = index + 1;
      record.progress.splitTime = null;
      record.progress.gapToNearest = 0;
      record.progress.finished = false;
      record.progress.invalidDirection = false;
      record.positionScore = record.state.routeDistance;
      record.finishOrder = 0;
      record.finishTime = Number.POSITIVE_INFINITY;
      record.crashCount = 0;
      record.wrongWayTime = 0;
      record.lastImpactForce = 0;
      record.nearestGapMetres = 0;
      record.state.finished = false;
      record.state.finishTime = null;
      record.state.wrongWay = false;
      this.standingIndices[index] = index;
    }
  }

  /** Keeps debug/capture teleports race-valid without weakening normal gate rules. */
  debugSynchronizeVehicle(vehicleId: string, routeDistance: number, raceTime: number): void {
    const record = this.requireRecord(vehicleId);
    record.checkpoints.reset(routeDistance);
    let completedCount = 0;
    for (let index = 0; index < this.checkpointSystem.checkpoints.length; index += 1) {
      if (this.checkpointSystem.checkpoints[index]!.distance >= routeDistance) break;
      record.checkpoints.splitTimes[index] = raceTime;
      completedCount += 1;
    }
    record.checkpoints.completedCount = completedCount;
    record.checkpoints.lastPassedIndex = completedCount - 1;
    record.checkpoints.missedCheckpoint = false;
    record.wrongWayTime = 0;
    record.progress.checkpointIndex = completedCount;
    record.progress.invalidDirection = false;
    record.progress.normalizedStageProgress = THREE.MathUtils.clamp(
      routeDistance / Math.max(this.terrain.routeLength, 1),
      0,
      1,
    );
    record.positionScore = completedCount * this.terrain.routeLength + routeDistance;
    record.state.wrongWay = false;
  }

  update(deltaSeconds: number, raceTime: number, events?: ProgressUpdateEvent[]): void {
    for (let index = 0; index < this.records.length; index += 1) {
      const record = this.records[index]!;
      const state = record.state;
      const track = this.terrain.sampleTrackData(state.position.x, state.position.z, state.routeDistance);
      const previousRouteDistance = record.checkpoints.lastRouteDistance;
      this.checkpointSystem.update(state, track, record.checkpoints, raceTime, record.checkpointUpdate);

      // A small per-tick threshold rejects projection shimmer while still
      // detecting sustained reversing at ordinary recovery speeds.
      const reversingAlongRoute = state.routeDistance < previousRouteDistance - 0.025;
      if (state.wrongWay || reversingAlongRoute) record.wrongWayTime += deltaSeconds;
      else record.wrongWayTime = Math.max(0, record.wrongWayTime - deltaSeconds * 1.8);
      record.progress.invalidDirection = record.wrongWayTime > 0.7 || record.checkpoints.missedCheckpoint;
      state.wrongWay = record.progress.invalidDirection;
      if (record.progress.finished) {
        // A finished racer can roll or drift beyond the timing line while the
        // rest of the field completes. That must not resurrect a race-invalid
        // warning after its ordered finish was already accepted.
        record.wrongWayTime = 0;
        record.progress.invalidDirection = false;
        state.wrongWay = false;
      }

      record.progress.checkpointIndex = record.checkpoints.completedCount;
      const nextCheckpoint = this.checkpointSystem.checkpoints[record.checkpoints.completedCount];
      const segmentLimit = nextCheckpoint?.distance ?? this.terrain.routeLength;
      const acceptedRouteDistance = Math.min(state.routeDistance, segmentLimit);
      record.progress.normalizedStageProgress = Math.max(
        0,
        Math.min(1, acceptedRouteDistance / Math.max(this.terrain.routeLength, 1)),
      );
      record.positionScore = record.checkpoints.completedCount * this.terrain.routeLength + acceptedRouteDistance;

      const crossedFinish = record.checkpoints.completedCount >= this.checkpointSystem.checkpoints.length
        && state.routeDistance >= this.terrain.routeLength - 3.5
        && !record.progress.invalidDirection;
      let newlyFinished = false;
      if (!record.progress.finished && crossedFinish) {
        const routeDelta = state.routeDistance - previousRouteDistance;
        const crossingFraction = routeDelta > 0.0001
          ? Math.max(0, Math.min(1, (this.terrain.routeLength - 3.5 - previousRouteDistance) / routeDelta))
          : 1;
        record.finishTime = raceTime - deltaSeconds + crossingFraction * deltaSeconds;
        this.assignFinishOrder(record);
        record.progress.finished = true;
        state.finished = true;
        state.finishTime = record.finishTime;
        newlyFinished = true;
      }

      if (state.impactForce > 0.38 && record.lastImpactForce <= 0.38) record.crashCount += 1;
      record.lastImpactForce = state.impactForce;

      if (events && (
        record.checkpointUpdate.passedIndex >= 0
        || record.checkpointUpdate.newlyMissed
        || newlyFinished
      )) {
        events.push({
          vehicleId: state.id,
          passedCheckpoint: record.checkpointUpdate.passedIndex,
          newlyMissedCheckpoint: record.checkpointUpdate.newlyMissed,
          newlyFinished,
        });
      }
    }

    this.updateStandingsAndGaps();
    this.updateSplitDeltas();
  }

  getProgress(vehicleId: string): RaceProgress {
    const record = this.requireRecord(vehicleId);
    return record.progress;
  }

  getFinishTime(vehicleId: string): number {
    return this.requireRecord(vehicleId).finishTime;
  }

  getCrashCount(vehicleId: string): number {
    return this.requireRecord(vehicleId).crashCount;
  }

  getSplitTimes(vehicleId: string): Readonly<Float64Array> {
    return this.requireRecord(vehicleId).checkpoints.splitTimes;
  }

  getMissedCheckpointDistance(vehicleId: string): number | null {
    const record = this.requireRecord(vehicleId);
    if (!record.checkpoints.missedCheckpoint) return null;
    return this.checkpointSystem.checkpoints[record.checkpoints.completedCount]?.distance ?? null;
  }

  getStandingVehicleId(position: number): string | null {
    const index = this.standingIndices[position - 1];
    return index === undefined ? null : this.records[index]!.state.id;
  }

  getGapToNearestMetres(vehicleId: string): number {
    return this.requireRecord(vehicleId).nearestGapMetres;
  }

  recordCrash(vehicleId: string): void {
    this.requireRecord(vehicleId).crashCount += 1;
  }

  forceFinish(vehicleId: string, finishTime: number): void {
    const record = this.requireRecord(vehicleId);
    if (record.progress.finished) return;
    record.finishTime = finishTime;
    this.assignFinishOrder(record);
    record.progress.finished = true;
    record.state.finished = true;
    record.state.finishTime = finishTime;
    record.checkpoints.completedCount = this.checkpointSystem.checkpoints.length;
    record.progress.checkpointIndex = record.checkpoints.completedCount;
    record.progress.normalizedStageProgress = 1;
    record.positionScore = record.checkpoints.completedCount * this.terrain.routeLength + this.terrain.routeLength;
    this.updateStandingsAndGaps();
  }

  allFinished(): boolean {
    return this.finishCount >= this.records.length;
  }

  private updateStandingsAndGaps(): void {
    // Four elements: insertion sort is deterministic and avoids comparator churn.
    for (let index = 1; index < this.standingIndices.length; index += 1) {
      const value = this.standingIndices[index]!;
      let cursor = index - 1;
      while (cursor >= 0 && this.compareRecords(value, this.standingIndices[cursor]!) < 0) {
        this.standingIndices[cursor + 1] = this.standingIndices[cursor]!;
        cursor -= 1;
      }
      this.standingIndices[cursor + 1] = value;
    }

    for (let positionIndex = 0; positionIndex < this.standingIndices.length; positionIndex += 1) {
      const record = this.records[this.standingIndices[positionIndex]!]!;
      record.progress.racePosition = positionIndex + 1;
      if (this.standingIndices.length < 2) {
        record.progress.gapToNearest = 0;
        continue;
      }
      const neighborPosition = positionIndex === 0 ? 1 : positionIndex - 1;
      const neighbor = this.records[this.standingIndices[neighborPosition]!]!;
      const distanceDelta = record.state.routeDistance - neighbor.state.routeDistance;
      record.nearestGapMetres = distanceDelta;
      const speedReference = Math.max(8, (record.state.speedKph + neighbor.state.speedKph) / 7.2);
      // Signed seconds: positive means this racer is ahead of the nearest neighbor.
      record.progress.gapToNearest = distanceDelta / speedReference;
    }
  }

  private updateSplitDeltas(): void {
    const checkpointCount = this.checkpointSystem.checkpoints.length;
    for (let checkpointIndex = 0; checkpointIndex < checkpointCount; checkpointIndex += 1) {
      let bestTime = Number.POSITIVE_INFINITY;
      for (let recordIndex = 0; recordIndex < this.records.length; recordIndex += 1) {
        const split = this.records[recordIndex]!.checkpoints.splitTimes[checkpointIndex]!;
        if (Number.isFinite(split)) bestTime = Math.min(bestTime, split);
      }
      if (!Number.isFinite(bestTime)) continue;
      for (let recordIndex = 0; recordIndex < this.records.length; recordIndex += 1) {
        const record = this.records[recordIndex]!;
        if (record.checkpoints.lastPassedIndex !== checkpointIndex) continue;
        const ownTime = record.checkpoints.splitTimes[checkpointIndex]!;
        record.progress.splitTime = Number.isFinite(ownTime) ? ownTime - bestTime : null;
      }
    }
  }

  private compareRecords(firstIndex: number, secondIndex: number): number {
    const first = this.records[firstIndex]!;
    const second = this.records[secondIndex]!;
    if (first.progress.finished && second.progress.finished) return first.finishOrder - second.finishOrder;
    if (first.progress.finished) return -1;
    if (second.progress.finished) return 1;
    if (first.positionScore !== second.positionScore) return second.positionScore - first.positionScore;
    return first.startOrder - second.startOrder;
  }

  private assignFinishOrder(finishingRecord: VehicleProgressRecord): void {
    let order = 1;
    for (let index = 0; index < this.records.length; index += 1) {
      const record = this.records[index]!;
      if (!record.progress.finished || record === finishingRecord) continue;
      if (
        record.finishTime < finishingRecord.finishTime
        || (record.finishTime === finishingRecord.finishTime && record.startOrder < finishingRecord.startOrder)
      ) order += 1;
      else record.finishOrder += 1;
    }
    finishingRecord.finishOrder = order;
    this.finishCount += 1;
  }

  private requireRecord(vehicleId: string): VehicleProgressRecord {
    const record = this.recordsById.get(vehicleId);
    if (!record) throw new Error(`Unknown race vehicle: ${vehicleId}`);
    return record;
  }
}
