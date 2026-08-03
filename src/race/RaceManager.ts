import type {
  ControlIntent,
  GamePhase,
  RaceProgress,
  RaceResult,
  TerrainSampler,
  VehicleState,
} from '../types/contracts';
import { BestTimeStore } from './BestTimeStore';
import { CheckpointSystem, type CheckpointSystemOptions } from './CheckpointSystem';
import { ProgressTracker, type ProgressUpdateEvent } from './ProgressTracker';
import { ResultsManager } from './ResultsManager';

export type RaceEvent =
  | { type: 'countdown'; value: number }
  | { type: 'go' }
  | { type: 'checkpoint'; vehicleId: string; checkpointIndex: number; splitTime: number | null }
  | { type: 'missed-checkpoint'; vehicleId: string; checkpointIndex: number }
  | { type: 'vehicle-finished'; vehicleId: string; placement: number; time: number }
  | { type: 'race-finished'; results: readonly RaceResult[] }
  | { type: 'paused' }
  | { type: 'resumed' };

export type RaceEventListener = (event: RaceEvent) => void;

export interface RaceRecoverableVehicle {
  readonly state: Readonly<{ id: string }>;
  recover(): void;
  recoverAt(routeDistance: number, lateralOffset?: number): void;
}

export interface RaceManagerOptions {
  countdownSeconds?: number;
  checkpointOptions?: CheckpointSystemOptions;
  stageId?: string;
  bestTimeStore?: BestTimeStore;
  trailingRacerTimeout?: number;
  eventListener?: RaceEventListener;
}

/** Complete restart-safe point-to-point race flow and rules authority. */
export class RaceManager {
  readonly checkpointSystem: CheckpointSystem;
  readonly progressTracker: ProgressTracker;

  phase: GamePhase = 'title';
  raceTime = 0;
  countdownRemaining = 0;
  falseStartAttempts = 0;

  private readonly resultsManager = new ResultsManager();
  private readonly bestTimeStore: BestTimeStore;
  private readonly countdownSeconds: number;
  private readonly trailingRacerTimeout: number;
  private readonly progressEvents: ProgressUpdateEvent[] = [];
  private readonly playerVehicleId: string;
  private eventListener: RaceEventListener | null;
  private phaseBeforePause: GamePhase = 'racing';
  private lastCountdownBeat = 0;
  private playerFinishTime: number | null = null;
  private finalResults: RaceResult[] = [];
  private cachedBestTime: number | null;

  constructor(
    private readonly terrain: TerrainSampler,
    private readonly vehicles: readonly VehicleState[],
    options: RaceManagerOptions = {},
  ) {
    if (vehicles.length === 0) throw new Error('RaceManager requires at least one vehicle.');
    const player = vehicles.find((vehicle) => vehicle.isPlayer) ?? vehicles[0]!;
    this.playerVehicleId = player.id;
    this.checkpointSystem = new CheckpointSystem(terrain, options.checkpointOptions);
    this.progressTracker = new ProgressTracker(terrain, this.checkpointSystem, vehicles);
    this.countdownSeconds = Math.max(1, options.countdownSeconds ?? 3);
    this.trailingRacerTimeout = Math.max(2, options.trailingRacerTimeout ?? 12);
    this.bestTimeStore = options.bestTimeStore ?? new BestTimeStore(options.stageId);
    this.cachedBestTime = this.bestTimeStore.load();
    this.eventListener = options.eventListener ?? null;
  }

  get controlsEnabled(): boolean {
    return this.phase === 'racing';
  }

  get playerFinished(): boolean {
    return this.progressTracker.getProgress(this.playerVehicleId).finished;
  }

  get bestTime(): number | null {
    return this.cachedBestTime;
  }

  setEventListener(listener: RaceEventListener | null): void {
    this.eventListener = listener;
  }

  /** Starts a clean three-beat countdown. Vehicle transforms are reset by their owners. */
  beginCountdown(): void {
    this.progressTracker.reset();
    this.phase = 'countdown';
    this.raceTime = 0;
    this.countdownRemaining = this.countdownSeconds;
    this.lastCountdownBeat = Math.ceil(this.countdownRemaining);
    this.playerFinishTime = null;
    this.falseStartAttempts = 0;
    this.finalResults = [];
    this.emit({ type: 'countdown', value: this.lastCountdownBeat });
  }

  restart(): void {
    this.beginCountdown();
  }

  returnToTitle(): void {
    this.progressTracker.reset();
    this.phase = 'title';
    this.raceTime = 0;
    this.countdownRemaining = 0;
    this.playerFinishTime = null;
    this.falseStartAttempts = 0;
    this.finalResults = [];
  }

  pause(): void {
    if (this.phase !== 'racing' && this.phase !== 'countdown') return;
    this.phaseBeforePause = this.phase;
    this.phase = 'paused';
    this.emit({ type: 'paused' });
  }

  resume(): void {
    if (this.phase !== 'paused') return;
    this.phase = this.phaseBeforePause;
    this.emit({ type: 'resumed' });
  }

  update(deltaSeconds: number): void {
    const delta = Math.min(Math.max(deltaSeconds, 0), 0.1);
    if (this.phase === 'countdown') {
      this.countdownRemaining = Math.max(0, this.countdownRemaining - delta);
      const beat = Math.ceil(this.countdownRemaining);
      if (beat > 0 && beat !== this.lastCountdownBeat) {
        this.lastCountdownBeat = beat;
        this.emit({ type: 'countdown', value: beat });
      }
      if (this.countdownRemaining <= 0) {
        this.phase = 'racing';
        this.lastCountdownBeat = 0;
        this.emit({ type: 'go' });
      }
      return;
    }
    if (this.phase !== 'racing') return;

    this.raceTime += delta;
    this.progressEvents.length = 0;
    this.progressTracker.update(delta, this.raceTime, this.progressEvents);
    for (let index = 0; index < this.progressEvents.length; index += 1) {
      this.processProgressEvent(this.progressEvents[index]!);
    }

    if (this.progressTracker.allFinished()) {
      this.completeRace();
      return;
    }
    if (
      this.playerFinishTime !== null
      && this.raceTime - this.playerFinishTime >= this.trailingRacerTimeout
    ) {
      this.finishTrailingRacers();
      this.completeRace();
    }
  }

  /** Copies controls only while that racer is live, preventing countdown input. */
  gateControl(
    source: Readonly<ControlIntent>,
    target: ControlIntent,
    vehicleId = this.playerVehicleId,
  ): ControlIntent {
    const live = this.phase === 'racing' && !this.progressTracker.getProgress(vehicleId).finished;
    if (!live) {
      if (this.phase === 'countdown' && (
        source.throttle > 0.05
        || source.brake > 0.05
        || Math.abs(source.steer) > 0.08
        || source.handbrake
      )) this.falseStartAttempts += 1;
      target.throttle = 0;
      target.brake = 0;
      target.steer = 0;
      target.handbrake = false;
      target.recover = false;
      return target;
    }
    target.throttle = Math.max(0, Math.min(1, source.throttle));
    target.brake = Math.max(0, Math.min(1, source.brake));
    target.steer = Math.max(-1, Math.min(1, source.steer));
    target.handbrake = source.handbrake;
    target.recover = source.recover;
    return target;
  }

  controlsEnabledFor(vehicleId: string): boolean {
    return this.phase === 'racing' && !this.progressTracker.getProgress(vehicleId).finished;
  }

  getProgress(vehicleId: string): RaceProgress {
    return this.progressTracker.getProgress(vehicleId);
  }

  getPlayerProgress(): RaceProgress {
    return this.progressTracker.getProgress(this.playerVehicleId);
  }

  getSplitTimes(vehicleId: string): Readonly<Float64Array> {
    return this.progressTracker.getSplitTimes(vehicleId);
  }

  getResults(): readonly RaceResult[] {
    return this.finalResults;
  }

  getStandingVehicleId(position: number): string | null {
    return this.progressTracker.getStandingVehicleId(position);
  }

  getDistanceToFinish(vehicleId: string): number {
    const state = this.vehicles.find((vehicle) => vehicle.id === vehicleId);
    if (!state) throw new Error(`Unknown race vehicle: ${vehicleId}`);
    return Math.max(0, this.terrain.routeLength - state.routeDistance);
  }

  getGapToNearestMetres(vehicleId: string): number {
    return this.progressTracker.getGapToNearestMetres(vehicleId);
  }

  recordCrash(vehicleId: string): void {
    this.progressTracker.recordCrash(vehicleId);
  }

  /**
   * Keeps R-recovery race-valid: a missed gate respawns just before that gate;
   * otherwise the vehicle's own latest physically safe point is used.
   */
  recoverVehicle(vehicle: RaceRecoverableVehicle): void {
    const missedDistance = this.progressTracker.getMissedCheckpointDistance(vehicle.state.id);
    if (missedDistance === null) vehicle.recover();
    else vehicle.recoverAt(Math.max(0, missedDistance - 8), 0);
  }

  getRecoveryRouteDistance(vehicleId: string): number | null {
    const missedDistance = this.progressTracker.getMissedCheckpointDistance(vehicleId);
    return missedDistance === null ? null : Math.max(0, missedDistance - 8);
  }

  /** Debug/capture support only; normal play still requires ordered crossings. */
  debugSynchronizeVehicle(vehicleId: string, routeDistance: number): void {
    this.progressTracker.debugSynchronizeVehicle(vehicleId, routeDistance, this.raceTime);
  }

  /** Deterministic debug/harness path; normal play finishes through the final gate. */
  forceFinishRace(): void {
    if (this.phase !== 'racing') {
      this.phase = 'racing';
      this.raceTime = Math.max(this.raceTime, 1);
    }
    let timeOffset = 0;
    for (let position = 1; position <= this.vehicles.length; position += 1) {
      const vehicleId = this.progressTracker.getStandingVehicleId(position);
      if (!vehicleId || this.progressTracker.getProgress(vehicleId).finished) continue;
      this.progressTracker.forceFinish(vehicleId, this.raceTime + timeOffset);
      if (vehicleId === this.playerVehicleId) {
        this.playerFinishTime = this.raceTime + timeOffset;
        this.cachedBestTime = this.bestTimeStore.saveIfBetter(this.playerFinishTime);
      }
      timeOffset += 0.08;
    }
    this.completeRace();
  }

  private processProgressEvent(event: ProgressUpdateEvent): void {
    const progress = this.progressTracker.getProgress(event.vehicleId);
    if (event.passedCheckpoint >= 0) {
      this.emit({
        type: 'checkpoint',
        vehicleId: event.vehicleId,
        checkpointIndex: event.passedCheckpoint,
        splitTime: progress.splitTime,
      });
    }
    if (event.newlyMissedCheckpoint) {
      this.emit({
        type: 'missed-checkpoint',
        vehicleId: event.vehicleId,
        checkpointIndex: progress.checkpointIndex,
      });
    }
    if (event.newlyFinished) {
      const finishTime = this.progressTracker.getFinishTime(event.vehicleId);
      if (event.vehicleId === this.playerVehicleId) {
        this.playerFinishTime = finishTime;
        this.cachedBestTime = this.bestTimeStore.saveIfBetter(finishTime);
      }
      this.emit({
        type: 'vehicle-finished',
        vehicleId: event.vehicleId,
        placement: progress.racePosition,
        time: finishTime,
      });
    }
  }

  private finishTrailingRacers(): void {
    let timeOffset = 0.1;
    for (let position = 1; position <= this.vehicles.length; position += 1) {
      const vehicleId = this.progressTracker.getStandingVehicleId(position);
      if (!vehicleId || this.progressTracker.getProgress(vehicleId).finished) continue;
      const state = this.vehicles.find((vehicle) => vehicle.id === vehicleId)!;
      const remainingDistance = Math.max(0, this.terrain.routeLength - state.routeDistance);
      const estimatedSeconds = remainingDistance / Math.max(13, state.speedKph / 3.6);
      this.progressTracker.forceFinish(vehicleId, this.raceTime + estimatedSeconds + timeOffset);
      timeOffset += 0.1;
    }
  }

  private completeRace(): void {
    if (this.phase === 'finished') return;
    this.phase = 'finished';
    this.countdownRemaining = 0;
    this.finalResults = this.resultsManager.build(
      this.vehicles,
      this.progressTracker,
      this.cachedBestTime,
    );
    this.emit({ type: 'race-finished', results: this.finalResults });
  }

  private emit(event: RaceEvent): void {
    this.eventListener?.(event);
  }
}
