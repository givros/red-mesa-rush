import * as THREE from 'three';
import type { VehicleState } from '../types/contracts';
import type { AIPersonality } from './AIPersonality';

export interface AvoidanceOutput {
  steeringBias: number;
  speedScale: number;
  nearestDistance: number;
}

const FORWARD = new THREE.Vector3(0, 0, 1);
const RIGHT = new THREE.Vector3(1, 0, 0);

/** Predictive local-space avoidance for the four-car field. */
export class Avoidance {
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();

  evaluate(
    vehicle: VehicleState,
    others: readonly VehicleState[],
    personality: AIPersonality,
    output: AvoidanceOutput,
  ): void {
    this.forward.copy(FORWARD).applyQuaternion(vehicle.quaternion);
    this.right.copy(RIGHT).applyQuaternion(vehicle.quaternion);
    let steeringBias = 0;
    let speedScale = 1;
    let nearestDistance = Number.POSITIVE_INFINITY;

    for (let index = 0; index < others.length; index += 1) {
      const other = others[index]!;
      if (other.id === vehicle.id || other.finished) continue;
      const offsetX = other.position.x - vehicle.position.x;
      const offsetZ = other.position.z - vehicle.position.z;
      const longitudinal = offsetX * this.forward.x + offsetZ * this.forward.z;
      if (longitudinal < -2.5 || longitudinal > 18) continue;
      const lateral = offsetX * this.right.x + offsetZ * this.right.z;
      const distance = Math.hypot(offsetX, offsetZ);
      nearestDistance = Math.min(nearestDistance, distance);
      if (Math.abs(lateral) > 3.6) continue;

      const proximity = 1 - THREE.MathUtils.clamp((longitudinal - 1.5) / 16.5, 0, 1);
      const side = Math.abs(lateral) < 0.15
        ? (personality.overtakeBias >= 0.5 ? 1 : -1)
        : -Math.sign(lateral);
      steeringBias += side * proximity * personality.avoidanceStrength;
      const closingSpeed = vehicle.forwardSpeed - other.forwardSpeed;
      if (longitudinal > 0 && closingSpeed > 0) {
        speedScale = Math.min(speedScale, THREE.MathUtils.clamp(0.62 + longitudinal * 0.035, 0.62, 1));
      }
    }

    output.steeringBias = THREE.MathUtils.clamp(steeringBias, -0.75, 0.75);
    output.speedScale = speedScale;
    output.nearestDistance = nearestDistance;
  }
}

