import * as THREE from 'three';
import type { GamePhase, TerrainSampler, VehicleState } from '../types/contracts';

export type CameraMode = 'chase' | 'hood' | 'cinematic';

const UP = new THREE.Vector3(0, 1, 0);

/** Spring-damped chase camera with terrain clearance and event-driven impulse. */
export class ChaseCamera {
  private mode: CameraMode = 'chase';
  private readonly positionVelocity = new THREE.Vector3();
  private readonly lookVelocity = new THREE.Vector3();
  private readonly lookAt = new THREE.Vector3();
  private readonly desiredPosition = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly routeLateral = new THREE.Vector3();
  private readonly routeCameraPoint = new THREE.Vector3();
  private readonly sightPoint = new THREE.Vector3();
  private shake = 0;
  private shakeTime = 0;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly terrain: TerrainSampler,
  ) {}

  setMode(mode: CameraMode): void {
    this.mode = mode;
  }

  get currentMode(): CameraMode {
    return this.mode;
  }

  impulse(amount: number): void {
    this.shake = Math.min(0.75, this.shake + amount);
  }

  snap(vehicle: VehicleState): void {
    this.calculateTargets(vehicle, 'racing', 0);
    this.camera.position.copy(this.desiredPosition);
    this.lookAt.copy(this.desiredLook);
    this.positionVelocity.set(0, 0, 0);
    this.lookVelocity.set(0, 0, 0);
    this.camera.lookAt(this.lookAt);
  }

  update(
    dt: number,
    vehicle: VehicleState,
    phase: GamePhase,
    phaseTime: number,
    motionIntensity: number,
  ): void {
    this.calculateTargets(vehicle, phase, phaseTime);
    springVector(this.camera.position, this.positionVelocity, this.desiredPosition, phase === 'intro' ? 3.6 : 8.5, dt);
    springVector(this.lookAt, this.lookVelocity, this.desiredLook, phase === 'intro' ? 4.2 : 11, dt);

    let ground = this.terrain.sampleHeight(this.camera.position.x, this.camera.position.z);
    // A straight spring path can cut through the inside of a switchback and hit
    // the canyon roof. Return to the route-safe desired point instead of lifting
    // the camera onto the cliff rim (which makes the car look miniature).
    if (ground > vehicle.position.y + 8) {
      this.camera.position.x = this.desiredPosition.x;
      this.camera.position.z = this.desiredPosition.z;
      this.camera.position.y = this.desiredPosition.y;
      this.positionVelocity.set(0, 0, 0);
      ground = this.terrain.sampleHeight(this.camera.position.x, this.camera.position.z);
    }
    if (this.camera.position.y < ground + 1.25) {
      this.camera.position.y = ground + 1.25;
      this.positionVelocity.y = Math.max(0, this.positionVelocity.y);
    }
    if (this.mode === 'chase' && phase === 'racing') {
      if (vehicle.airborne) {
        const minimumAirborneHeight = vehicle.position.y + 3.1;
        if (this.camera.position.y < minimumAirborneHeight) {
          this.camera.position.y = minimumAirborneHeight;
          this.positionVelocity.y = Math.max(0, vehicle.velocity.y * 0.65);
        }
        if (this.lookAt.y < vehicle.position.y + 0.9) {
          this.lookAt.y = vehicle.position.y + 0.9;
          this.lookVelocity.y = Math.max(0, vehicle.velocity.y * 0.45);
        }
      }
      const maximumUsefulHeight = Math.max(this.desiredPosition.y + 3.2, vehicle.position.y + 8.5);
      if (this.camera.position.y > maximumUsefulHeight) {
        this.camera.position.y = maximumUsefulHeight;
        this.positionVelocity.y = Math.min(0, this.positionVelocity.y);
      }
      this.preserveVehicleLineOfSight(vehicle);
    }

    this.shakeTime += dt * 37;
    this.shake *= Math.exp(-7 * dt);
    if (this.shake > 0.002 && motionIntensity > 0) {
      const amplitude = this.shake * motionIntensity;
      this.camera.position.x += Math.sin(this.shakeTime * 1.17) * amplitude;
      this.camera.position.y += Math.sin(this.shakeTime * 1.73) * amplitude * 0.55;
      this.camera.position.z += Math.cos(this.shakeTime * 1.41) * amplitude * 0.35;
    }

    const speedFactor = Math.min(1, vehicle.speedKph / 145);
    const targetFov = this.mode === 'hood' ? 72 : 57 + speedFactor * 12 + (vehicle.airborne ? 3 : 0);
    this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-4.8 * dt));
    this.camera.updateProjectionMatrix();
    this.camera.up.lerp(UP, 1 - Math.exp(-8 * dt)).normalize();
    this.camera.lookAt(this.lookAt);
  }

  private calculateTargets(vehicle: VehicleState, phase: GamePhase, phaseTime: number): void {
    this.forward.set(0, 0, 1).applyQuaternion(vehicle.quaternion).normalize();
    // Match CourseRoute's positive authored lateral axis (+X when forward is +Z).
    this.routeLateral.crossVectors(UP, this.forward).normalize();

    const trackSection = phase === 'racing'
      ? this.terrain.sampleTrackData(vehicle.position.x, vehicle.position.z, vehicle.routeDistance).section
      : null;
    if (trackSection === 'quarry' && this.mode !== 'hood') {
      // The quarry is a compact, multi-arm hairpin. A conventional low chase
      // offset can sit beneath an adjacent terrace, so use a deliberate rally-
      // broadcast overhead angle while keeping the car and next turn readable.
      const cinematic = this.mode === 'cinematic';
      const height = cinematic ? 13 : 8;
      this.desiredPosition.copy(vehicle.position);
      this.desiredPosition.addScaledVector(this.forward, cinematic ? -10 : -8);
      if (cinematic) this.desiredPosition.addScaledVector(this.routeLateral, 10);
      this.desiredPosition.y = vehicle.position.y + height;
      this.desiredLook.copy(vehicle.position).addScaledVector(this.forward, cinematic ? 4 : 8);
      this.desiredLook.y += 0.9;
      return;
    }

    if (this.mode === 'cinematic' && phase === 'racing') {
      const angle = phaseTime * 0.16;
      this.terrain.sampleRoute(
        Math.max(0, vehicle.routeDistance - 15 + Math.cos(angle) * 2.2),
        8.5 + Math.sin(angle) * 2.4,
        this.desiredPosition,
      );
      this.desiredPosition.y += 7.4;
      this.desiredLook.copy(vehicle.position).addScaledVector(this.forward, 3.5);
      this.desiredLook.y += 1.1;
      return;
    }

    if (phase === 'intro' || phase === 'countdown' || phase === 'finished') {
      const orbitSpeed = phase === 'finished' ? 0.38 : 0.24;
      const angle = phaseTime * orbitSpeed + (phase === 'finished' ? 1.8 : -0.8);
      const lateral = Math.sin(angle) * (phase === 'finished' ? 7.5 : 5.5);
      const longitudinal = Math.cos(angle) * (phase === 'finished' ? 7 : 5) - 6;
      this.terrain.sampleRoute(
        Math.max(0, vehicle.routeDistance + longitudinal),
        lateral,
        this.desiredPosition,
      );
      this.desiredPosition.y += phase === 'finished' ? 5.5 : 6.2;
      this.desiredLook.copy(vehicle.position).addScaledVector(this.forward, phase === 'finished' ? 2.5 : 1.2);
      this.desiredLook.y += 1.2;
      return;
    }

    if (this.mode === 'hood') {
      this.desiredPosition.copy(vehicle.position).addScaledVector(this.forward, 1.25);
      this.desiredPosition.y += 1.55;
      this.desiredLook.copy(this.desiredPosition).addScaledVector(this.forward, 15);
      this.desiredLook.y += 0.25;
      return;
    }

    const speedFactor = Math.min(1, vehicle.speedKph / 150);
    const slide = THREE.MathUtils.clamp(vehicle.angularVelocity.y * 1.25, -1.4, 1.4);
    const distance = 8.2 + speedFactor * 3.8 + (vehicle.airborne ? 1.6 : 0);
    // Follow the actual spline behind the vehicle. On tight canyon bends a
    // straight world-space offset lands inside the cliff wall.
    this.terrain.sampleRoute(
      Math.max(0, vehicle.routeDistance - distance * 0.88),
      slide,
      this.routeCameraPoint,
    );
    this.desiredPosition.copy(this.routeCameraPoint);
    this.desiredPosition.y = Math.max(
      this.routeCameraPoint.y + 4.2 + speedFactor * 1.15,
      vehicle.position.y + 3.5 + (vehicle.airborne ? 1.2 : 0),
    );
    this.desiredLook.copy(vehicle.position).addScaledVector(this.forward, 5.5 + speedFactor * 8);
    this.desiredLook.addScaledVector(this.routeLateral, slide * 0.35);
    this.desiredLook.y += 1.05;
  }

  private preserveVehicleLineOfSight(vehicle: VehicleState): void {
    let blocked = false;
    for (let sample = 1; sample <= 4; sample += 1) {
      const alpha = sample / 5;
      this.sightPoint.lerpVectors(this.camera.position, vehicle.position, alpha);
      this.sightPoint.y += alpha * 1.05;
      if (this.terrain.sampleHeight(this.sightPoint.x, this.sightPoint.z) > this.sightPoint.y - 0.25) {
        blocked = true;
        break;
      }
    }
    if (!blocked) return;
    // A route-safe reset is bounded and cannot ratchet the camera upward every
    // frame on a ridge, unlike repeatedly adding clearance to a blocked ray.
    this.camera.position.copy(this.desiredPosition);
    this.camera.position.y += 1.25;
    this.positionVelocity.set(0, 0, 0);
  }
}

function springVector(
  value: THREE.Vector3,
  velocity: THREE.Vector3,
  target: THREE.Vector3,
  frequency: number,
  dt: number,
): void {
  const damping = 2 * frequency;
  const stiffness = frequency * frequency;
  velocity.x += ((target.x - value.x) * stiffness - velocity.x * damping) * dt;
  velocity.y += ((target.y - value.y) * stiffness - velocity.y * damping) * dt;
  velocity.z += ((target.z - value.z) * stiffness - velocity.z * damping) * dt;
  value.addScaledVector(velocity, dt);
}
