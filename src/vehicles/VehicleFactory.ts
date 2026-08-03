import type { TerrainSampler, VehicleTuning } from '../types/contracts';
import { Vehicle, type VehicleDefinition, type VehicleSpawn } from './Vehicle';

const PLAYER_TUNING: VehicleTuning = {
  wheelbase: 2.52,
  trackWidth: 1.86,
  rideHeight: 0.62,
  suspensionTravel: 0.5,
  spring: 33_000,
  damper: 5_100,
  antiRoll: 9_200,
  mass: 1_640,
  engineForce: 10_800,
  brakeForce: 15_800,
  maxSpeed: 50,
  steeringRate: 2.7,
  highSpeedSteering: 0.34,
  handbrakeGrip: 0.34,
  drag: 0.82,
};

const AGGRESSIVE_TUNING: VehicleTuning = {
  wheelbase: 2.92,
  trackWidth: 1.96,
  rideHeight: 0.68,
  suspensionTravel: 0.58,
  spring: 36_500,
  damper: 5_250,
  antiRoll: 8_400,
  mass: 1_920,
  engineForce: 12_100,
  brakeForce: 16_200,
  maxSpeed: 51,
  steeringRate: 2.35,
  highSpeedSteering: 0.3,
  handbrakeGrip: 0.3,
  drag: 0.9,
};

const CLEAN_TUNING: VehicleTuning = {
  wheelbase: 3.18,
  trackWidth: 1.82,
  rideHeight: 0.59,
  suspensionTravel: 0.46,
  spring: 35_200,
  damper: 5_800,
  antiRoll: 11_300,
  mass: 1_820,
  engineForce: 10_900,
  brakeForce: 16_500,
  maxSpeed: 52,
  steeringRate: 2.2,
  highSpeedSteering: 0.32,
  handbrakeGrip: 0.38,
  drag: 0.78,
};

const ERRATIC_TUNING: VehicleTuning = {
  wheelbase: 2.18,
  trackWidth: 1.68,
  rideHeight: 0.72,
  suspensionTravel: 0.66,
  spring: 28_800,
  damper: 4_250,
  antiRoll: 6_200,
  mass: 1_330,
  engineForce: 9_900,
  brakeForce: 13_900,
  maxSpeed: 47,
  steeringRate: 3.15,
  highSpeedSteering: 0.3,
  handbrakeGrip: 0.25,
  drag: 0.86,
};

export const PLAYER_VEHICLE_DEFINITION: VehicleDefinition = {
  id: 'player',
  name: 'Mesa Lynx',
  isPlayer: true,
  tuning: PLAYER_TUNING,
  wheelRadius: 0.46,
  collisionRadius: 1.25,
  centerOfMassHeight: 0.68,
  weightDistributionFront: 0.52,
  maximumSteeringAngle: 0.58,
  angularInertia: { pitch: 2_250, yaw: 2_720, roll: 1_820 },
  automaticRecovery: true,
};

export const AGGRESSIVE_VEHICLE_DEFINITION: VehicleDefinition = {
  id: 'aggressive',
  name: 'Iron Jackal',
  isPlayer: false,
  tuning: AGGRESSIVE_TUNING,
  wheelRadius: 0.5,
  collisionRadius: 1.4,
  centerOfMassHeight: 0.72,
  weightDistributionFront: 0.55,
  maximumSteeringAngle: 0.53,
  angularInertia: { pitch: 2_850, yaw: 3_420, roll: 2_250 },
  automaticRecovery: true,
};

export const CLEAN_VEHICLE_DEFINITION: VehicleDefinition = {
  id: 'clean',
  name: 'Canyon Heron',
  isPlayer: false,
  tuning: CLEAN_TUNING,
  wheelRadius: 0.45,
  collisionRadius: 1.38,
  centerOfMassHeight: 0.64,
  weightDistributionFront: 0.51,
  maximumSteeringAngle: 0.48,
  angularInertia: { pitch: 2_680, yaw: 3_580, roll: 2_020 },
  automaticRecovery: true,
};

export const ERRATIC_VEHICLE_DEFINITION: VehicleDefinition = {
  id: 'erratic',
  name: 'Dust Gecko',
  isPlayer: false,
  tuning: ERRATIC_TUNING,
  wheelRadius: 0.43,
  collisionRadius: 1.08,
  centerOfMassHeight: 0.76,
  weightDistributionFront: 0.49,
  maximumSteeringAngle: 0.64,
  angularInertia: { pitch: 1_620, yaw: 1_730, roll: 1_310 },
  automaticRecovery: true,
};

/** Named rendering-independent player model for orchestration and tests. */
export class PlayerVehicle extends Vehicle {
  constructor(terrain: TerrainSampler, spawn: VehicleSpawn) {
    super(PLAYER_VEHICLE_DEFINITION, terrain, spawn);
  }
}

export function createPlayerVehicle(terrain: TerrainSampler, spawn: VehicleSpawn): PlayerVehicle {
  return new PlayerVehicle(terrain, spawn);
}

export function createOpponentVehicles(
  terrain: TerrainSampler,
  spawns: readonly [VehicleSpawn, VehicleSpawn, VehicleSpawn],
): [Vehicle, Vehicle, Vehicle] {
  return [
    new Vehicle(AGGRESSIVE_VEHICLE_DEFINITION, terrain, spawns[0]),
    new Vehicle(CLEAN_VEHICLE_DEFINITION, terrain, spawns[1]),
    new Vehicle(ERRATIC_VEHICLE_DEFINITION, terrain, spawns[2]),
  ];
}
