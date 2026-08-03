import * as THREE from 'three';
import type { Vehicle } from './Vehicle';

export interface VehicleCollisionSummary {
  pairCount: number;
  strongestImpact: number;
}

const impulse = new THREE.Vector3();
const firstContact = new THREE.Vector3();
const secondContact = new THREE.Vector3();

/**
 * Resolves four-car contact as symmetric horizontal disc impulses. The detailed
 * vehicle silhouettes remain rendering-only; simple proxies keep contact stable.
 */
export function resolveVehicleCollisions(
  vehicles: readonly Vehicle[],
  summary?: VehicleCollisionSummary,
): void {
  let pairCount = 0;
  let strongestImpact = 0;

  for (let firstIndex = 0; firstIndex < vehicles.length; firstIndex += 1) {
    const first = vehicles[firstIndex]!;
    for (let secondIndex = firstIndex + 1; secondIndex < vehicles.length; secondIndex += 1) {
      const second = vehicles[secondIndex]!;
      if (Math.abs(first.state.position.y - second.state.position.y) > 1.7) continue;

      let normalX = second.state.position.x - first.state.position.x;
      let normalZ = second.state.position.z - first.state.position.z;
      const combinedRadius = first.definition.collisionRadius + second.definition.collisionRadius;
      const distanceSq = normalX * normalX + normalZ * normalZ;
      if (distanceSq >= combinedRadius * combinedRadius) continue;

      let distance = Math.sqrt(distanceSq);
      if (distance < 0.0001) {
        normalX = 1;
        normalZ = 0;
        distance = 1;
      } else {
        normalX /= distance;
        normalZ /= distance;
      }

      const firstMass = first.definition.tuning.mass;
      const secondMass = second.definition.tuning.mass;
      const totalMass = firstMass + secondMass;
      const penetration = combinedRadius - Math.sqrt(Math.max(distanceSq, 0));
      first.translate(-normalX * penetration * secondMass / totalMass, 0, -normalZ * penetration * secondMass / totalMass);
      second.translate(normalX * penetration * firstMass / totalMass, 0, normalZ * penetration * firstMass / totalMass);

      const relativeVelocityX = second.state.velocity.x - first.state.velocity.x;
      const relativeVelocityZ = second.state.velocity.z - first.state.velocity.z;
      const closingSpeed = relativeVelocityX * normalX + relativeVelocityZ * normalZ;
      if (closingSpeed < 0) {
        const inverseMass = 1 / firstMass + 1 / secondMass;
        const impulseMagnitude = -(1.1 * closingSpeed) / inverseMass;
        firstContact.set(
          first.state.position.x + normalX * first.definition.collisionRadius,
          (first.state.position.y + second.state.position.y) * 0.5,
          first.state.position.z + normalZ * first.definition.collisionRadius,
        );
        secondContact.set(
          second.state.position.x - normalX * second.definition.collisionRadius,
          firstContact.y,
          second.state.position.z - normalZ * second.definition.collisionRadius,
        );
        impulse.set(normalX * impulseMagnitude, 0, normalZ * impulseMagnitude);
        first.applyImpulse(impulse.multiplyScalar(-1), firstContact);
        impulse.set(normalX * impulseMagnitude, 0, normalZ * impulseMagnitude);
        second.applyImpulse(impulse, secondContact);

        // A small contact-patch friction impulse gives glancing side impacts a
        // readable yaw response without making every rub spin both vehicles.
        const tangentX = -normalZ;
        const tangentZ = normalX;
        const tangentialSpeed = relativeVelocityX * tangentX + relativeVelocityZ * tangentZ;
        const tangentImpulse = THREE.MathUtils.clamp(
          -tangentialSpeed / inverseMass * 0.16,
          -impulseMagnitude * 0.22,
          impulseMagnitude * 0.22,
        );
        impulse.set(tangentX * -tangentImpulse, 0, tangentZ * -tangentImpulse);
        first.applyImpulse(impulse, firstContact);
        impulse.set(tangentX * tangentImpulse, 0, tangentZ * tangentImpulse);
        second.applyImpulse(impulse, secondContact);

        const severity = THREE.MathUtils.clamp(Math.abs(closingSpeed) / 17, 0, 1);
        first.registerImpact(severity);
        second.registerImpact(severity);
        strongestImpact = Math.max(strongestImpact, severity);
      }
      pairCount += 1;
    }
  }

  if (summary) {
    summary.pairCount = pairCount;
    summary.strongestImpact = strongestImpact;
  }
}
