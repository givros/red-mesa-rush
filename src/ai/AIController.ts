import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import type { ControlIntent, TerrainSampler, VehicleState } from '../types/contracts';
import { Avoidance, type AvoidanceOutput } from './Avoidance';
import type { AIPersonality } from './AIPersonality';
import {
  RacingLine,
  type AlternateRacingRoute,
  type RacingLineTarget,
} from './RacingLine';

const LOCAL_FORWARD = new THREE.Vector3(0, 0, 1);

export interface AIFrameTelemetry {
  targetSpeed: number;
  targetRouteDistance: number;
  lineOffset: number;
  steeringError: number;
  avoidanceDistance: number;
  mistakeActive: boolean;
  recovering: boolean;
  decisionInterval: number;
}

/** Converts terrain/race observations into the same ControlIntent used by the player. */
export class AIController {
  readonly intent: ControlIntent = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
    recover: false,
  };
  readonly telemetry: AIFrameTelemetry = {
    targetSpeed: 0,
    targetRouteDistance: 0,
    lineOffset: 0,
    steeringError: 0,
    avoidanceDistance: Number.POSITIVE_INFINITY,
    mistakeActive: false,
    recovering: false,
    decisionInterval: 1,
  };

  private readonly racingLine: RacingLine;
  private readonly avoidance = new Avoidance();
  private readonly random: SeededRandom;
  private readonly target: RacingLineTarget = {
    point: new THREE.Vector3(),
    tangent: new THREE.Vector3(0, 0, 1),
    distance: 0,
    lateralOffset: 0,
    section: 'plateau',
    width: 10,
    usingAlternateRoute: false,
  };
  private readonly avoidanceOutput: AvoidanceOutput = {
    steeringBias: 0,
    speedScale: 1,
    nearestDistance: Number.POSITIVE_INFINITY,
  };
  private readonly forward = new THREE.Vector3();
  private readonly terrainNormal = new THREE.Vector3();
  private mistakeTime = 0;
  private mistakeSteer = 0;
  private mistakeThrottleScale = 1;
  private stuckTime = 0;
  private lastProgress = 0;
  private recoveryPulse = false;

  constructor(
    readonly personality: AIPersonality,
    private readonly terrain: TerrainSampler,
    seed: number,
    alternateRockRoute?: AlternateRacingRoute,
  ) {
    this.racingLine = new RacingLine(terrain, personality, alternateRockRoute);
    this.random = new SeededRandom(seed);
  }

  reset(routeDistance = 0): void {
    this.random.reset();
    this.intent.throttle = 0;
    this.intent.brake = 0;
    this.intent.steer = 0;
    this.intent.handbrake = false;
    this.intent.recover = false;
    this.mistakeTime = 0;
    this.mistakeSteer = 0;
    this.mistakeThrottleScale = 1;
    this.stuckTime = 0;
    this.lastProgress = routeDistance;
    this.recoveryPulse = false;
    this.telemetry.recovering = false;
    this.telemetry.mistakeActive = false;
  }

  update(
    deltaSeconds: number,
    vehicle: VehicleState,
    vehicles: readonly VehicleState[],
    player: VehicleState,
    controlsEnabled: boolean,
  ): Readonly<ControlIntent> {
    this.intent.recover = false;
    if (!controlsEnabled || vehicle.finished) {
      this.intent.throttle = 0;
      this.intent.brake = vehicle.finished ? 0.35 : 0;
      this.intent.steer = 0;
      this.intent.handbrake = false;
      return this.intent;
    }

    const speed = vehicle.speedKph / 3.6;
    const lookAhead = THREE.MathUtils.clamp(
      this.personality.lookAheadBase + speed * this.personality.lookAheadSpeedScale,
      8,
      42,
    );
    this.updateMistake(deltaSeconds);
    const lineBias = this.mistakeTime > 0 ? this.mistakeSteer * 0.16 : 0;
    this.racingLine.sample(vehicle, lookAhead, lineBias, this.target);
    this.avoidance.evaluate(vehicle, vehicles, this.personality, this.avoidanceOutput);

    this.forward.copy(LOCAL_FORWARD).applyQuaternion(vehicle.quaternion).normalize();
    const desiredX = this.target.point.x - vehicle.position.x;
    const desiredZ = this.target.point.z - vehicle.position.z;
    const desiredLength = Math.max(0.001, Math.hypot(desiredX, desiredZ));
    const desiredNormalizedX = desiredX / desiredLength;
    const desiredNormalizedZ = desiredZ / desiredLength;
    const dot = this.forward.x * desiredNormalizedX + this.forward.z * desiredNormalizedZ;
    const cross = this.forward.z * desiredNormalizedX - this.forward.x * desiredNormalizedZ;
    const steeringError = Math.atan2(cross, dot);
    let steering = steeringError * this.personality.steeringGain + this.avoidanceOutput.steeringBias;

    const targetSurface = this.terrain.sampleSurface(this.target.point.x, this.target.point.z);
    const surfaceScale = this.personality.surfaceSpeedScale[targetSurface.type];
    let targetSpeed = this.personality.sectionSpeed[this.target.section] * surfaceScale;
    targetSpeed *= this.avoidanceOutput.speedScale;

    const nearDistance = Math.min(this.terrain.routeLength, vehicle.routeDistance + lookAhead * 0.55);
    const farDistance = Math.min(this.terrain.routeLength, vehicle.routeDistance + lookAhead * 1.4);
    this.racingLine.samplePathPoint(
      nearDistance,
      this.target.lateralOffset,
      this.target.usingAlternateRoute,
      this.target.point,
    );
    const nearHeight = this.terrain.sampleHeight(this.target.point.x, this.target.point.z);
    this.racingLine.samplePathPoint(
      farDistance,
      this.target.lateralOffset,
      this.target.usingAlternateRoute,
      this.target.point,
    );
    const farHeight = this.terrain.sampleHeight(this.target.point.x, this.target.point.z);
    this.terrain.sampleNormal(this.target.point.x, this.target.point.z, this.terrainNormal);
    const drop = nearHeight - farHeight;
    const landingSlope = 1 - THREE.MathUtils.clamp(this.terrainNormal.y, 0, 1);
    if (drop > 1.7) {
      const jumpScale = THREE.MathUtils.clamp(1 - drop * 0.035 - landingSlope * 0.45, 0.68, 1);
      targetSpeed *= THREE.MathUtils.lerp(jumpScale, 1, 1 - this.personality.jumpCaution);
      steering *= 0.82;
    }

    // Gentle rubber-banding adjusts normal throttle demand, never transforms or
    // maximum speed, and fades out over the final 12 percent of the stage.
    const gapToPlayer = player.routeDistance - vehicle.routeDistance;
    if (vehicle.routeProgress < 0.88) {
      const rubberBand = THREE.MathUtils.clamp(
        gapToPlayer / 180 * this.personality.rubberBandStrength,
        -0.045,
        0.055,
      );
      targetSpeed *= 1 + rubberBand;
    }
    targetSpeed *= this.mistakeThrottleScale;

    const speedError = targetSpeed - speed;
    let throttle = THREE.MathUtils.clamp(speedError / 7 + 0.42, 0, 1) * this.personality.throttleAggression;
    let brake = THREE.MathUtils.clamp((-speedError - this.personality.brakeMargin) / 8, 0, 1);
    if (Math.abs(steeringError) > 0.72) {
      throttle *= 0.72;
      brake = Math.max(brake, THREE.MathUtils.clamp((Math.abs(steeringError) - 0.72) * 0.42, 0, 0.45));
    }

    let handbrake = Math.abs(steeringError) > 1.08
      && speed > 11
      && this.target.section !== 'ridge'
      && this.target.section !== 'river';
    if (this.personality.id === 'clean') handbrake = handbrake && speed > targetSpeed + 4;
    if (vehicle.airborne) {
      steering *= 0.18;
      handbrake = false;
      brake *= 0.25;
      throttle = THREE.MathUtils.clamp(throttle, 0.25, 0.72);
    }

    this.updateRecovery(deltaSeconds, vehicle);
    if (this.telemetry.recovering && this.stuckTime < this.personality.recoveryDelay) {
      // Back-and-steer escape attempt before using the explicit safety reset.
      throttle = 0;
      brake = 0.72;
      steering = this.personality.id === 'erratic' ? -0.8 : 0.72;
      handbrake = false;
    }

    this.intent.throttle = THREE.MathUtils.clamp(throttle, 0, 1);
    this.intent.brake = THREE.MathUtils.clamp(brake, 0, 1);
    this.intent.steer = THREE.MathUtils.clamp(steering + this.mistakeSteer, -1, 1);
    this.intent.handbrake = handbrake;
    if (this.recoveryPulse) {
      this.intent.recover = true;
      this.recoveryPulse = false;
    }

    this.telemetry.targetSpeed = targetSpeed;
    this.telemetry.targetRouteDistance = this.target.distance;
    this.telemetry.lineOffset = this.target.lateralOffset;
    this.telemetry.steeringError = steeringError;
    this.telemetry.avoidanceDistance = this.avoidanceOutput.nearestDistance;
    this.telemetry.mistakeActive = this.mistakeTime > 0;
    return this.intent;
  }

  private updateMistake(deltaSeconds: number): void {
    if (this.mistakeTime > 0) {
      this.mistakeTime = Math.max(0, this.mistakeTime - deltaSeconds);
      if (this.mistakeTime === 0) {
        this.mistakeSteer = 0;
        this.mistakeThrottleScale = 1;
      }
      return;
    }

    if (this.random.next() >= this.personality.mistakeChancePerSecond * deltaSeconds) return;
    this.mistakeTime = this.random.range(
      this.personality.mistakeDurationMin,
      this.personality.mistakeDurationMax,
    );
    this.mistakeSteer = this.random.signed(this.personality.id === 'clean' ? 0.1 : 0.34);
    this.mistakeThrottleScale = this.random.range(0.72, this.personality.id === 'erratic' ? 1.08 : 0.92);
  }

  private updateRecovery(deltaSeconds: number, vehicle: VehicleState): void {
    const meaningfulProgress = vehicle.routeDistance > this.lastProgress + 0.35;
    // Ordered-gate invalidity wins over raw forward movement. Otherwise an AI
    // that drove past a missed gate kept clearing its stuck timer forever.
    if (vehicle.wrongWay || Math.abs(vehicle.roll) > 1.2) {
      this.stuckTime += deltaSeconds;
    } else if (meaningfulProgress) {
      this.lastProgress = vehicle.routeDistance;
      this.stuckTime = Math.max(0, this.stuckTime - deltaSeconds * 2);
    } else if (vehicle.speedKph < 5) {
      this.stuckTime += deltaSeconds;
    } else {
      this.stuckTime = Math.max(0, this.stuckTime - deltaSeconds * 0.5);
    }

    this.telemetry.recovering = this.stuckTime > 1.6;
    if (this.stuckTime > this.personality.recoveryDelay) {
      this.recoveryPulse = true;
      this.stuckTime = 0;
      this.lastProgress = vehicle.routeDistance;
    }
  }
}
