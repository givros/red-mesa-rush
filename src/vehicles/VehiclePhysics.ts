import * as THREE from 'three';
import type {
  ControlIntent,
  SurfaceDefinition,
  SurfaceType,
  TerrainSampler,
  VehicleState,
} from '../types/contracts';
import { evaluateDrivetrain, type DrivetrainOutput } from './Drivetrain';
import {
  evaluateSuspension,
  type SuspensionInput,
  type SuspensionOutput,
} from './Suspension';
import {
  evaluateTireForces,
  type TireForceInput,
  type TireForceOutput,
} from './TireModel';
import type { VehicleDefinition, VehicleSpawn } from './Vehicle';

const FIXED_DT = 1 / 60;
const GRAVITY = 9.81;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const FORWARD_LOCAL = new THREE.Vector3(0, 0, 1);
const RIGHT_LOCAL = new THREE.Vector3(1, 0, 0);
const SURFACES: readonly SurfaceType[] = ['gravel', 'sand', 'mud', 'rock', 'water'];

interface ObstacleColliderBase {
  id: string;
  radius: number;
  halfHeight?: number;
  height?: number;
  restitution?: number;
  friction?: number;
  damageScale?: number;
}

export type ObstacleCollider = ObstacleColliderBase & (
  | { center: Readonly<{ x: number; y: number; z: number }>; position?: Readonly<{ x: number; y: number; z: number }> }
  | { position: Readonly<{ x: number; y: number; z: number }>; center?: Readonly<{ x: number; y: number; z: number }> }
);

export interface VehicleFrameEvents {
  tookOff: boolean;
  landed: boolean;
  landingForce: number;
  bottomOutMask: number;
  impacted: boolean;
  impactForce: number;
  impactPoint: THREE.Vector3;
  recovered: boolean;
  surfaceChanged: boolean;
  previousSurface: SurfaceType;
}

/** Internal fixed-step custom four-contact vehicle simulation. */
export class VehiclePhysics {
  readonly events: VehicleFrameEvents = {
    tookOff: false,
    landed: false,
    landingForce: 0,
    bottomOutMask: 0,
    impacted: false,
    impactForce: 0,
    impactPoint: new THREE.Vector3(),
    recovered: false,
    surfaceChanged: false,
    previousSurface: 'gravel',
  };

  private readonly totalForce = new THREE.Vector3();
  private readonly totalTorque = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly wheelForward = new THREE.Vector3();
  private readonly wheelRight = new THREE.Vector3();
  private readonly hardpoint = new THREE.Vector3();
  private readonly relativePoint = new THREE.Vector3();
  private readonly pointVelocity = new THREE.Vector3();
  private readonly wheelForce = new THREE.Vector3();
  private readonly torqueScratch = new THREE.Vector3();
  private readonly normalAverage = new THREE.Vector3();
  private readonly chassisTerrainNormal = new THREE.Vector3(0, 1, 0);
  private readonly alignmentAxis = new THREE.Vector3();
  private readonly routePoint = new THREE.Vector3();
  private readonly routeTangent = new THREE.Vector3();
  private readonly previousPosition = new THREE.Vector3();
  private readonly impulseScratch = new THREE.Vector3();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly suspensionOutput: SuspensionOutput = {
    compression: 0,
    compressionVelocity: 0,
    force: 0,
    bottomedOut: false,
  };
  private readonly suspensionInput: SuspensionInput = {
    length: 0,
    previousCompression: 0,
    restLength: 0,
    travel: 0,
    springRate: 0,
    damperRate: 0,
    preloadForce: 0,
    deltaSeconds: FIXED_DT,
  };
  private readonly tireOutput: TireForceOutput = {
    longitudinalForce: 0,
    lateralForce: 0,
    longitudinalSlip: 0,
    lateralSlip: 0,
    rollingResistance: 0,
  };
  private readonly tireInput: TireForceInput = {
    longitudinalSpeed: 0,
    lateralSpeed: 0,
    wheelLinearSpeed: 0,
    requestedDriveForce: 0,
    requestedBrakeForce: 0,
    normalForce: 0,
    frontWheel: false,
    handbrake: false,
    handbrakeGrip: 1,
    surface: {
      type: 'gravel',
      grip: 1,
      lateralGrip: 1,
      rollingResistance: 0,
      suspensionRoughness: 0,
      wetness: 0,
      waterDepth: 0,
      dust: 0,
    },
  };
  private readonly drivetrainOutput: DrivetrainOutput = {
    driveForce: 0,
    reverseForce: 0,
    wheelTorque: 0,
    rpm: 900,
    gear: 1,
  };
  private readonly wheelAngularVelocity = new Float32Array(4);
  private readonly wheelNormalForce = new Float32Array(4);
  private readonly wheelSurfaces: SurfaceDefinition[] = [];
  private readonly surfaceCounts = new Uint8Array(SURFACES.length);

  private lastSafeDistance = 0;
  private lastSafeLateral = 0;
  private safeSampleTimer = 0;
  private recoveryCooldown = 0;
  private incapacitatedTime = 0;
  private recoverHeld = false;
  private hadGroundContact = false;
  private landingSteerInstability = 0;
  private pendingRecoveryEvent = false;
  private previousBottomOutMask = 0;
  private surfaceSampleParity = 0;

  constructor(
    private readonly state: VehicleState,
    private readonly definition: VehicleDefinition,
    private readonly terrain: TerrainSampler,
  ) {}

  reset(spawn: VehicleSpawn): void {
    const lateral = spawn.lateralOffset ?? 0;
    this.terrain.sampleRoute(spawn.routeDistance, lateral, this.routePoint);
    this.terrain.sampleRouteTangent(spawn.routeDistance, this.routeTangent).normalize();
    const yaw = Math.atan2(this.routeTangent.x, this.routeTangent.z) + (spawn.yawOffset ?? 0);
    const groundHeight = this.terrain.sampleHeight(this.routePoint.x, this.routePoint.z);

    this.state.position.set(
      this.routePoint.x,
      groundHeight + this.definition.tuning.rideHeight + this.definition.wheelRadius + 0.04,
      this.routePoint.z,
    );
    this.euler.set(0, yaw, 0, 'YXZ');
    this.state.quaternion.setFromEuler(this.euler);
    this.state.velocity.set(0, 0, 0);
    this.state.angularVelocity.set(0, 0, 0);
    this.state.yaw = yaw;
    this.state.pitch = 0;
    this.state.roll = 0;
    this.state.forwardSpeed = 0;
    this.state.speedKph = 0;
    this.state.rpm = 900;
    this.state.gear = 1;
    this.state.routeDistance = Math.max(0, Math.min(this.terrain.routeLength, spawn.routeDistance));
    this.state.routeProgress = this.state.routeDistance / Math.max(this.terrain.routeLength, 1);
    const spawnSurface = this.terrain.sampleSurface(this.routePoint.x, this.routePoint.z);
    this.state.currentSurface = spawnSurface.type;
    this.state.airborne = false;
    this.state.landingForce = 0;
    this.state.impactForce = 0;
    this.state.damage = 0;
    this.state.wrongWay = false;
    this.state.finished = false;
    this.state.finishTime = null;

    for (let index = 0; index < 4; index += 1) {
      const wheel = this.state.wheelStates[index]!;
      wheel.localPosition.y = -this.definition.tuning.rideHeight;
      wheel.contactPoint.copy(this.state.position);
      wheel.contactNormal.set(0, 1, 0);
      wheel.compression = 0.5;
      wheel.compressionVelocity = 0;
      wheel.grounded = false;
      wheel.surface = this.state.currentSurface;
      this.wheelSurfaces[index] = spawnSurface;
      wheel.longitudinalSlip = 0;
      wheel.lateralSlip = 0;
      wheel.rotation = 0;
      wheel.steeringAngle = 0;
      wheel.driveTorque = 0;
      wheel.brakeForce = 0;
      this.wheelAngularVelocity[index] = 0;
      this.wheelNormalForce[index] = 0;
    }

    this.lastSafeDistance = this.state.routeDistance;
    this.lastSafeLateral = lateral;
    this.safeSampleTimer = 0;
    this.recoveryCooldown = 0;
    this.incapacitatedTime = 0;
    this.recoverHeld = false;
    this.hadGroundContact = false;
    this.landingSteerInstability = 0;
    this.pendingRecoveryEvent = false;
    this.previousBottomOutMask = 0;
    this.surfaceSampleParity = 0;
    this.clearFrameEvents();
  }

  beginFrame(): void {
    this.clearFrameEvents();
  }

  stepFixed(
    intent: Readonly<ControlIntent>,
    obstacles: readonly ObstacleCollider[],
    preserveFrameEvents = false,
  ): void {
    if (!preserveFrameEvents) this.clearFrameEvents();
    else if (this.pendingRecoveryEvent) {
      this.events.recovered = true;
      this.pendingRecoveryEvent = false;
    }
    this.recoveryCooldown = Math.max(0, this.recoveryCooldown - FIXED_DT);
    this.state.landingForce *= 0.88;
    this.state.impactForce *= 0.86;

    const recoverPressed = intent.recover && !this.recoverHeld;
    this.recoverHeld = intent.recover;
    if (recoverPressed && this.recoveryCooldown <= 0) {
      this.performRecovery(false);
      return;
    }

    const throttle = Math.max(0, Math.min(1, intent.throttle));
    const brake = Math.max(0, Math.min(1, intent.brake));
    this.landingSteerInstability *= 0.94;
    const steer = Math.max(-1, Math.min(1, intent.steer + this.landingSteerInstability));
    const wasAirborne = this.state.airborne;
    const preStepVerticalSpeed = this.state.velocity.y;
    const tuning = this.definition.tuning;
    const mass = tuning.mass;

    this.previousPosition.copy(this.state.position);
    this.forward.copy(FORWARD_LOCAL).applyQuaternion(this.state.quaternion).normalize();
    this.right.copy(RIGHT_LOCAL).applyQuaternion(this.state.quaternion).normalize();
    this.up.copy(WORLD_UP).applyQuaternion(this.state.quaternion).normalize();
    this.state.forwardSpeed = this.state.velocity.dot(this.forward);

    evaluateDrivetrain(
      this.state,
      tuning,
      throttle,
      brake,
      this.definition.wheelRadius,
      this.drivetrainOutput,
    );
    this.state.rpm += (this.drivetrainOutput.rpm - this.state.rpm) * 0.18;
    this.state.gear = this.drivetrainOutput.gear;

    this.totalForce.set(0, -mass * GRAVITY, 0);
    this.totalTorque.set(0, 0, 0);
    this.normalAverage.set(0, 0, 0);
    // One high-quality terrain normal query per chassis. Independent wheel
    // heights still drive all four springs; sharing the local slope avoids 16
    // extra height/projection queries per vehicle tick on procedural terrain.
    this.terrain.sampleNormal(
      this.state.position.x,
      this.state.position.z,
      this.chassisTerrainNormal,
    ).normalize();
    this.surfaceCounts.fill(0);
    let groundedWheels = 0;
    let currentBottomOutMask = 0;

    const speedSteeringScale = THREE.MathUtils.lerp(
      1,
      tuning.highSpeedSteering,
      Math.min(1, Math.abs(this.state.forwardSpeed) / Math.max(tuning.maxSpeed * 0.72, 1)),
    );
    const steerTarget = steer * this.definition.maximumSteeringAngle * speedSteeringScale;
    const steeringStep = tuning.steeringRate * FIXED_DT;

    for (let index = 0; index < 4; index += 1) {
      const wheel = this.state.wheelStates[index]!;
      const frontWheel = index < 2;
      wheel.steeringAngle = frontWheel
        ? moveTowards(wheel.steeringAngle, steerTarget, steeringStep)
        : 0;

      this.hardpoint
        .set(wheel.localPosition.x, 0, wheel.localPosition.z)
        .applyQuaternion(this.state.quaternion)
        .add(this.state.position);
      const groundHeight = this.terrain.sampleHeight(this.hardpoint.x, this.hardpoint.z);
      const springLength = this.hardpoint.y - groundHeight - this.definition.wheelRadius;
      const maximumLength = tuning.rideHeight + tuning.suspensionTravel * 0.5;
      const grounded = springLength <= maximumLength && springLength > -0.7;
      wheel.grounded = grounded;
      this.wheelNormalForce[index] = 0;

      if (!grounded) {
        const droopCompression = Math.max(0, wheel.compression - FIXED_DT * 3.6);
        wheel.compressionVelocity = (droopCompression - wheel.compression) / FIXED_DT;
        wheel.compression = droopCompression;
        wheel.localPosition.y = -maximumLength;
        wheel.longitudinalSlip *= 0.96;
        wheel.lateralSlip *= 0.9;
        wheel.driveTorque = this.drivetrainOutput.wheelTorque;
        wheel.brakeForce = 0;
        this.wheelAngularVelocity[index] += this.drivetrainOutput.wheelTorque * FIXED_DT * 0.4;
        wheel.rotation += this.wheelAngularVelocity[index]! * FIXED_DT;
        continue;
      }

      groundedWheels += 1;
      wheel.contactNormal.copy(this.chassisTerrainNormal);
      wheel.contactPoint.set(this.hardpoint.x, groundHeight, this.hardpoint.z);
      // Alternate left/right samples at 30 Hz. Every wheel retains its own
      // immutable surface definition, preserving split-surface behavior while
      // halving costly procedural route projections.
      if (((index + this.surfaceSampleParity) & 1) === 0) {
        this.wheelSurfaces[index] = this.terrain.sampleSurface(this.hardpoint.x, this.hardpoint.z);
      }
      const surface = this.wheelSurfaces[index]!;
      wheel.surface = surface.type;
      this.surfaceCounts[SURFACES.indexOf(surface.type)] += 1;
      this.normalAverage.add(wheel.contactNormal);

      const wheelStaticLoad = mass * GRAVITY * (
        frontWheel
          ? this.definition.weightDistributionFront * 0.5
          : (1 - this.definition.weightDistributionFront) * 0.5
      );

      this.suspensionInput.length = springLength;
      this.suspensionInput.previousCompression = wheel.compression;
      this.suspensionInput.restLength = tuning.rideHeight;
      this.suspensionInput.travel = tuning.suspensionTravel;
      this.suspensionInput.springRate = tuning.spring;
      this.suspensionInput.damperRate = tuning.damper;
      this.suspensionInput.preloadForce = wheelStaticLoad;
      evaluateSuspension(this.suspensionInput, this.suspensionOutput);
      wheel.compression = this.suspensionOutput.compression;
      wheel.compressionVelocity = this.suspensionOutput.compressionVelocity;
      wheel.localPosition.y = -Math.max(
        tuning.rideHeight - tuning.suspensionTravel * 0.5,
        Math.min(maximumLength, springLength),
      );
      if (this.suspensionOutput.bottomedOut) currentBottomOutMask |= 1 << index;

      const roughnessWave = Math.sin(this.hardpoint.x * 0.91 + this.hardpoint.z * 1.17 + index * 1.73)
        + Math.sin(this.hardpoint.x * 2.13 - this.hardpoint.z * 1.61 + index * 0.83) * 0.45;
      const roughnessLoad = roughnessWave * surface.suspensionRoughness * wheelStaticLoad * 0.11;
      const normalForce = Math.min(
        wheelStaticLoad * 4.2,
        Math.max(0, this.suspensionOutput.force + roughnessLoad),
      );
      this.wheelNormalForce[index] = normalForce;
      this.relativePoint.copy(wheel.contactPoint).sub(this.state.position);
      // The visual chassis origin is above the effective centre of mass. Keeping
      // this lever explicit makes pitch/roll response vary by vehicle silhouette.
      this.relativePoint.y = -this.definition.centerOfMassHeight;
      this.pointVelocity
        .crossVectors(this.state.angularVelocity, this.relativePoint)
        .add(this.state.velocity);

      const steeringCos = Math.cos(wheel.steeringAngle);
      const steeringSin = Math.sin(wheel.steeringAngle);
      this.wheelForward
        .copy(this.forward)
        .multiplyScalar(steeringCos)
        .addScaledVector(this.right, steeringSin)
        .projectOnPlane(wheel.contactNormal)
        .normalize();
      this.wheelRight.crossVectors(wheel.contactNormal, this.wheelForward).normalize();
      const longitudinalSpeed = this.pointVelocity.dot(this.wheelForward);
      const lateralSpeed = this.pointVelocity.dot(this.wheelRight);
      const braking = brake > 0 && this.state.forwardSpeed >= 1.15
        ? brake * tuning.brakeForce * 0.25
        : 0;
      const handbrakeForce = intent.handbrake && !frontWheel ? tuning.brakeForce * 0.34 : 0;
      const driveForce = (this.drivetrainOutput.driveForce + this.drivetrainOutput.reverseForce) * 0.25;

      this.tireInput.longitudinalSpeed = longitudinalSpeed;
      this.tireInput.lateralSpeed = lateralSpeed;
      this.tireInput.wheelLinearSpeed = this.wheelAngularVelocity[index]! * this.definition.wheelRadius;
      this.tireInput.requestedDriveForce = driveForce;
      this.tireInput.requestedBrakeForce = braking + handbrakeForce;
      this.tireInput.normalForce = normalForce;
      this.tireInput.frontWheel = frontWheel;
      this.tireInput.handbrake = intent.handbrake;
      this.tireInput.handbrakeGrip = tuning.handbrakeGrip;
      this.tireInput.surface = surface;
      evaluateTireForces(this.tireInput, this.tireOutput);

      wheel.longitudinalSlip = this.tireOutput.longitudinalSlip;
      wheel.lateralSlip = this.tireOutput.lateralSlip;
      wheel.driveTorque = this.drivetrainOutput.wheelTorque;
      wheel.brakeForce = braking + handbrakeForce;

      const resistanceDirection = Math.abs(longitudinalSpeed) > 0.1 ? Math.sign(longitudinalSpeed) : 0;
      const netLongitudinal = this.tireOutput.longitudinalForce
        - this.tireOutput.rollingResistance * resistanceDirection;
      this.wheelForce
        .copy(wheel.contactNormal)
        .multiplyScalar(normalForce)
        .addScaledVector(this.wheelForward, netLongitudinal)
        .addScaledVector(this.wheelRight, this.tireOutput.lateralForce);
      this.totalForce.add(this.wheelForce);
      this.torqueScratch.crossVectors(this.relativePoint, this.wheelForce);
      this.totalTorque.add(this.torqueScratch);

      const wheelInertia = 1.35;
      const tireReactionTorque = this.tireOutput.longitudinalForce * this.definition.wheelRadius;
      const brakeTorque = (braking + handbrakeForce) * this.definition.wheelRadius
        * Math.sign(this.wheelAngularVelocity[index]! || longitudinalSpeed);
      this.wheelAngularVelocity[index] += (
        this.drivetrainOutput.wheelTorque - tireReactionTorque - brakeTorque
      ) / wheelInertia * FIXED_DT;
      const maximumWheelSpeed = tuning.maxSpeed * 1.35 / this.definition.wheelRadius;
      this.wheelAngularVelocity[index] = THREE.MathUtils.clamp(
        this.wheelAngularVelocity[index]!,
        -maximumWheelSpeed * 0.55,
        maximumWheelSpeed,
      );
      wheel.rotation += this.wheelAngularVelocity[index]! * FIXED_DT;
    }

    this.events.bottomOutMask |= currentBottomOutMask & ~this.previousBottomOutMask;
    this.previousBottomOutMask = currentBottomOutMask;
    this.surfaceSampleParity ^= 1;

    if (groundedWheels > 0) {
      this.normalAverage.normalize();
      const frontRollDifference = this.state.wheelStates[0]!.compression - this.state.wheelStates[1]!.compression;
      const rearRollDifference = this.state.wheelStates[2]!.compression - this.state.wheelStates[3]!.compression;
      this.totalTorque.addScaledVector(
        this.forward,
        -(frontRollDifference + rearRollDifference) * tuning.antiRoll,
      );

      // A modest chassis-restoring moment keeps authored arcade stability while
      // still allowing the four independent springs to produce roll and pitch.
      this.alignmentAxis.crossVectors(this.up, this.normalAverage);
      this.totalTorque.addScaledVector(this.alignmentAxis, mass * 8.4);
    } else {
      // Limited angular correction in the air; enough to prepare a landing but
      // far below the authority of grounded tire forces.
      this.state.angularVelocity.x += (brake - throttle) * 0.24 * FIXED_DT;
      this.state.angularVelocity.y += steer * 0.18 * FIXED_DT;
    }

    const horizontalSpeedSq = this.state.velocity.x * this.state.velocity.x
      + this.state.velocity.z * this.state.velocity.z;
    const dragScale = tuning.drag * horizontalSpeedSq * 0.012;
    if (horizontalSpeedSq > 0.01) {
      const inverseHorizontalSpeed = 1 / Math.sqrt(horizontalSpeedSq);
      this.totalForce.x -= this.state.velocity.x * inverseHorizontalSpeed * dragScale;
      this.totalForce.z -= this.state.velocity.z * inverseHorizontalSpeed * dragScale;
    }

    this.state.velocity.addScaledVector(this.totalForce, FIXED_DT / mass);
    const maximumSpeed = tuning.maxSpeed * 1.12;
    const horizontalSpeed = Math.hypot(this.state.velocity.x, this.state.velocity.z);
    if (horizontalSpeed > maximumSpeed) {
      const scale = maximumSpeed / horizontalSpeed;
      this.state.velocity.x *= scale;
      this.state.velocity.z *= scale;
    }
    this.state.position.addScaledVector(this.state.velocity, FIXED_DT);

    this.state.angularVelocity.x += this.totalTorque.x / this.definition.angularInertia.pitch * FIXED_DT;
    this.state.angularVelocity.y += this.totalTorque.y / this.definition.angularInertia.yaw * FIXED_DT;
    this.state.angularVelocity.z += this.totalTorque.z / this.definition.angularInertia.roll * FIXED_DT;
    const angularDamping = groundedWheels > 0 ? 0.955 : 0.992;
    this.state.angularVelocity.multiplyScalar(angularDamping);
    this.state.angularVelocity.x = THREE.MathUtils.clamp(this.state.angularVelocity.x, -2.2, 2.2);
    this.state.angularVelocity.y = THREE.MathUtils.clamp(this.state.angularVelocity.y, -2.4, 2.4);
    this.state.angularVelocity.z = THREE.MathUtils.clamp(this.state.angularVelocity.z, -2.2, 2.2);
    integrateWorldAngularVelocity(this.state.quaternion, this.state.angularVelocity, FIXED_DT);

    this.resolveChassisTerrainContact();
    this.resolveObstacleCollisions(obstacles);
    this.updateDerivedState(groundedWheels, wasAirborne, preStepVerticalSpeed);
    this.updateSafeRecoveryPoint(groundedWheels);
    this.updateAutomaticRecovery(groundedWheels);
  }

  recover(): void {
    this.performRecovery(true);
  }

  private performRecovery(preserveEventForNextStep: boolean): void {
    this.terrain.sampleRoute(this.lastSafeDistance, this.lastSafeLateral, this.routePoint);
    this.terrain.sampleRouteTangent(this.lastSafeDistance, this.routeTangent).normalize();
    const yaw = Math.atan2(this.routeTangent.x, this.routeTangent.z);
    const height = this.terrain.sampleHeight(this.routePoint.x, this.routePoint.z);
    this.state.position.set(
      this.routePoint.x,
      height + this.definition.tuning.rideHeight + this.definition.wheelRadius + 0.18,
      this.routePoint.z,
    );
    this.euler.set(0, yaw, 0, 'YXZ');
    this.state.quaternion.setFromEuler(this.euler);
    this.state.velocity.set(0, 0, 0);
    this.state.angularVelocity.set(0, 0, 0);
    this.state.forwardSpeed = 0;
    this.state.speedKph = 0;
    this.state.rpm = 900;
    this.state.gear = 1;
    this.state.yaw = yaw;
    this.state.pitch = 0;
    this.state.roll = 0;
    this.state.routeDistance = this.lastSafeDistance;
    this.state.routeProgress = this.lastSafeDistance / Math.max(this.terrain.routeLength, 1);
    const recoverySurface = this.terrain.sampleSurface(this.routePoint.x, this.routePoint.z);
    this.state.currentSurface = recoverySurface.type;
    this.state.airborne = false;
    this.state.landingForce = 0;
    this.state.impactForce = 0;
    this.state.wrongWay = false;
    for (let index = 0; index < 4; index += 1) {
      const wheel = this.state.wheelStates[index]!;
      wheel.localPosition.y = -this.definition.tuning.rideHeight;
      wheel.compression = 0.5;
      wheel.compressionVelocity = 0;
      wheel.grounded = false;
      wheel.longitudinalSlip = 0;
      wheel.lateralSlip = 0;
      wheel.driveTorque = 0;
      wheel.brakeForce = 0;
      this.wheelAngularVelocity[index] = 0;
      this.wheelSurfaces[index] = recoverySurface;
    }
    this.recoveryCooldown = 2.5;
    this.incapacitatedTime = 0;
    this.hadGroundContact = false;
    this.previousBottomOutMask = 0;
    this.events.recovered = true;
    this.pendingRecoveryEvent = preserveEventForNextStep;
  }

  recoverAt(routeDistance: number, lateralOffset = 0): void {
    this.lastSafeDistance = THREE.MathUtils.clamp(routeDistance, 0, this.terrain.routeLength);
    this.lastSafeLateral = lateralOffset;
    this.performRecovery(true);
  }

  setForwardSpeed(speed: number): void {
    this.forward.copy(FORWARD_LOCAL).applyQuaternion(this.state.quaternion).normalize();
    const verticalVelocity = this.state.velocity.y;
    this.state.velocity.copy(this.forward).multiplyScalar(speed);
    this.state.velocity.y = verticalVelocity;
    this.state.forwardSpeed = speed;
    this.state.speedKph = Math.abs(speed) * 3.6;
  }

  applyImpulse(impulse: THREE.Vector3, worldPoint?: THREE.Vector3): void {
    this.state.velocity.addScaledVector(impulse, 1 / this.definition.tuning.mass);
    if (worldPoint) {
      this.relativePoint.copy(worldPoint).sub(this.state.position);
      this.torqueScratch.crossVectors(this.relativePoint, impulse);
      this.state.angularVelocity.x += this.torqueScratch.x / this.definition.angularInertia.pitch;
      this.state.angularVelocity.y += this.torqueScratch.y / this.definition.angularInertia.yaw;
      this.state.angularVelocity.z += this.torqueScratch.z / this.definition.angularInertia.roll;
    }
  }

  registerImpact(normalizedForce: number): void {
    const force = Math.max(0, Math.min(1, normalizedForce));
    this.state.impactForce = Math.max(this.state.impactForce, force);
    this.state.damage = Math.min(1, this.state.damage + force * 0.035);
    this.events.impacted = true;
    this.events.impactForce = Math.max(this.events.impactForce, force);
  }

  private resolveChassisTerrainContact(): void {
    const terrainHeight = this.terrain.sampleHeight(this.state.position.x, this.state.position.z);
    const minimumHeight = terrainHeight + 0.24;
    if (this.state.position.y >= minimumHeight) return;

    const impactSpeed = Math.max(0, -this.state.velocity.y);
    this.state.position.y = minimumHeight;
    if (this.state.velocity.y < 0) this.state.velocity.y *= -0.08;
    this.state.velocity.x *= 0.92;
    this.state.velocity.z *= 0.92;
    if (impactSpeed > 2.2) {
      const severity = Math.min(1, (impactSpeed - 2.2) / 11);
      this.events.impactPoint.copy(this.state.position);
      this.registerImpact(severity);
    }
  }

  private resolveObstacleCollisions(obstacles: readonly ObstacleCollider[]): void {
    const vehicleRadius = this.definition.collisionRadius;
    for (let index = 0; index < obstacles.length; index += 1) {
      const obstacle = obstacles[index]!;
      const center = (obstacle.center ?? obstacle.position)!;
      const halfHeight = obstacle.halfHeight ?? (obstacle.height !== undefined ? obstacle.height * 0.5 : 2);
      if (Math.abs(this.state.position.y - center.y) > halfHeight + 1.1) continue;

      const segmentX = this.state.position.x - this.previousPosition.x;
      const segmentZ = this.state.position.z - this.previousPosition.z;
      const segmentLengthSq = segmentX * segmentX + segmentZ * segmentZ;
      const toCenterX = center.x - this.previousPosition.x;
      const toCenterZ = center.z - this.previousPosition.z;
      const closestT = segmentLengthSq > 0.000001
        ? THREE.MathUtils.clamp((toCenterX * segmentX + toCenterZ * segmentZ) / segmentLengthSq, 0, 1)
        : 1;
      const closestX = this.previousPosition.x + segmentX * closestT;
      const closestZ = this.previousPosition.z + segmentZ * closestT;
      let normalX = closestX - center.x;
      let normalZ = closestZ - center.z;
      const combinedRadius = vehicleRadius + obstacle.radius;
      const distanceSq = normalX * normalX + normalZ * normalZ;
      if (distanceSq >= combinedRadius * combinedRadius) continue;

      let distance = Math.sqrt(distanceSq);
      if (distance < 0.0001) {
        normalX = -this.forward.x;
        normalZ = -this.forward.z;
        distance = 1;
      }
      normalX /= distance;
      normalZ /= distance;
      const penetration = combinedRadius - Math.sqrt(Math.max(distanceSq, 0));
      this.state.position.x += normalX * (penetration + 0.015);
      this.state.position.z += normalZ * (penetration + 0.015);

      const normalVelocity = this.state.velocity.x * normalX + this.state.velocity.z * normalZ;
      if (normalVelocity < 0) {
        const restitution = obstacle.restitution ?? 0.12;
        const impulseMagnitude = -(1 + restitution) * normalVelocity * this.definition.tuning.mass;
        this.impulseScratch.set(normalX * impulseMagnitude, 0, normalZ * impulseMagnitude);
        this.applyImpulse(this.impulseScratch, this.state.position);
        const tangentialRetention = 1 - (obstacle.friction ?? 0.16);
        const postNormalVelocity = this.state.velocity.x * normalX + this.state.velocity.z * normalZ;
        const tangentX = this.state.velocity.x - postNormalVelocity * normalX;
        const tangentZ = this.state.velocity.z - postNormalVelocity * normalZ;
        this.state.velocity.x = postNormalVelocity * normalX + tangentX * tangentialRetention;
        this.state.velocity.z = postNormalVelocity * normalZ + tangentZ * tangentialRetention;
        const severity = Math.min(1, Math.abs(normalVelocity) / 18 * (obstacle.damageScale ?? 1));
        this.events.impactPoint.set(closestX, this.state.position.y, closestZ);
        this.registerImpact(severity);
      }
    }
  }

  private updateDerivedState(groundedWheels: number, wasAirborne: boolean, preStepVerticalSpeed: number): void {
    this.forward.copy(FORWARD_LOCAL).applyQuaternion(this.state.quaternion).normalize();
    this.state.forwardSpeed = this.state.velocity.dot(this.forward);
    this.state.speedKph = Math.hypot(this.state.velocity.x, this.state.velocity.z) * 3.6;
    this.euler.setFromQuaternion(this.state.quaternion, 'YXZ');
    this.state.pitch = this.euler.x;
    this.state.yaw = this.euler.y;
    this.state.roll = this.euler.z;

    const track = this.terrain.sampleTrackData(
      this.state.position.x,
      this.state.position.z,
      this.state.routeDistance,
    );
    this.state.routeDistance = THREE.MathUtils.clamp(track.distance, 0, this.terrain.routeLength);
    this.state.routeProgress = this.state.routeDistance / Math.max(this.terrain.routeLength, 1);
    this.state.wrongWay = this.state.speedKph > 10 && this.forward.dot(track.tangent) < -0.38;

    const previousSurface = this.state.currentSurface;
    if (groundedWheels > 0) {
      let bestIndex = 0;
      for (let index = 1; index < this.surfaceCounts.length; index += 1) {
        if (this.surfaceCounts[index]! > this.surfaceCounts[bestIndex]!) bestIndex = index;
      }
      this.state.currentSurface = SURFACES[bestIndex]!;
    } else {
      this.state.currentSurface = this.terrain.sampleSurface(this.state.position.x, this.state.position.z).type;
    }
    if (previousSurface !== this.state.currentSurface) {
      this.events.surfaceChanged = true;
      this.events.previousSurface = previousSurface;
    }

    this.state.airborne = groundedWheels === 0;
    if (!this.hadGroundContact && groundedWheels > 0) this.hadGroundContact = true;
    if (this.hadGroundContact && !wasAirborne && this.state.airborne) this.events.tookOff = true;
    if (this.hadGroundContact && wasAirborne && !this.state.airborne) {
      const compressionKick = Math.max(
        this.state.wheelStates[0]!.compressionVelocity,
        this.state.wheelStates[1]!.compressionVelocity,
        this.state.wheelStates[2]!.compressionVelocity,
        this.state.wheelStates[3]!.compressionVelocity,
      );
      const landingSeverity = THREE.MathUtils.clamp(
        Math.max(0, -preStepVerticalSpeed - 1.2) / 10
          + Math.max(0, compressionKick) * 0.025
          + (1 - Math.max(0, this.up.dot(this.normalAverage))) * 0.42
          + Math.hypot(this.state.angularVelocity.x, this.state.angularVelocity.z) * 0.035,
        0,
        1,
      );
      this.state.landingForce = landingSeverity;
      this.events.landed = true;
      this.events.landingForce = landingSeverity;
      if (landingSeverity > 0.72) {
        this.state.velocity.multiplyScalar(THREE.MathUtils.lerp(0.9, 0.72, (landingSeverity - 0.72) / 0.28));
        this.state.damage = Math.min(1, this.state.damage + landingSeverity * 0.025);
        const instabilitySign = Math.sign(this.state.roll || this.state.angularVelocity.z || 1);
        this.landingSteerInstability = instabilitySign * landingSeverity * 0.16;
        if (landingSeverity > 0.92 && Math.abs(this.state.roll) > 0.3) {
          this.state.angularVelocity.z += instabilitySign * 0.65;
        }
      }
    }
  }

  private updateSafeRecoveryPoint(groundedWheels: number): void {
    this.safeSampleTimer += FIXED_DT;
    if (this.safeSampleTimer < 0.3) return;
    this.safeSampleTimer = 0;
    if (groundedWheels < 3 || this.up.y < 0.62 || this.state.wrongWay) return;

    const track = this.terrain.sampleTrackData(
      this.state.position.x,
      this.state.position.z,
      this.state.routeDistance,
    );
    if (Math.abs(track.lateralOffset) > track.width * 0.62) return;
    if (track.distance + 3 < this.lastSafeDistance) return;
    this.lastSafeDistance = track.distance;
    this.lastSafeLateral = THREE.MathUtils.clamp(track.lateralOffset, -track.width * 0.35, track.width * 0.35);
  }

  private updateAutomaticRecovery(groundedWheels: number): void {
    if (this.definition.automaticRecovery === false) return;
    const terrainHeight = this.terrain.sampleHeight(this.state.position.x, this.state.position.z);
    const upsideDown = this.up.y < 0.15;
    const fellThroughWorld = this.state.position.y < terrainHeight - 2;
    const stuckOnSide = groundedWheels < 2 && this.state.speedKph < 2 && Math.abs(this.state.roll) > 1.15;
    if (upsideDown || fellThroughWorld || stuckOnSide) this.incapacitatedTime += FIXED_DT;
    else this.incapacitatedTime = Math.max(0, this.incapacitatedTime - FIXED_DT * 2);

    if (fellThroughWorld || this.incapacitatedTime > 4.5) this.performRecovery(false);
  }

  private clearFrameEvents(): void {
    this.events.tookOff = false;
    this.events.landed = false;
    this.events.landingForce = 0;
    this.events.bottomOutMask = 0;
    this.events.impacted = false;
    this.events.impactForce = 0;
    this.events.recovered = this.pendingRecoveryEvent;
    this.pendingRecoveryEvent = false;
    this.events.surfaceChanged = false;
  }
}

function moveTowards(value: number, target: number, maximumDelta: number): number {
  if (value < target) return Math.min(value + maximumDelta, target);
  return Math.max(value - maximumDelta, target);
}

function integrateWorldAngularVelocity(
  quaternion: THREE.Quaternion,
  angularVelocity: THREE.Vector3,
  deltaSeconds: number,
): void {
  const halfDt = deltaSeconds * 0.5;
  const qx = quaternion.x;
  const qy = quaternion.y;
  const qz = quaternion.z;
  const qw = quaternion.w;
  const wx = angularVelocity.x;
  const wy = angularVelocity.y;
  const wz = angularVelocity.z;
  quaternion.set(
    qx + halfDt * (wx * qw + wy * qz - wz * qy),
    qy + halfDt * (-wx * qz + wy * qw + wz * qx),
    qz + halfDt * (wx * qy - wy * qx + wz * qw),
    qw + halfDt * (-wx * qx - wy * qy - wz * qz),
  ).normalize();
}
