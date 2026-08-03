import type { VehicleState, VehicleTuning } from '../types/contracts';

export interface DrivetrainOutput {
  driveForce: number;
  reverseForce: number;
  wheelTorque: number;
  rpm: number;
  gear: number;
}

const GEAR_SPEEDS = [0, 10, 19, 29, 39, 49, 60] as const;

/** Four-wheel-drive arcade powertrain with a broad, readable torque curve. */
export function evaluateDrivetrain(
  state: VehicleState,
  tuning: VehicleTuning,
  throttle: number,
  brake: number,
  wheelRadius: number,
  output: DrivetrainOutput,
): void {
  const speed = Math.abs(state.forwardSpeed);
  let gear = 1;
  while (gear < GEAR_SPEEDS.length - 1 && speed > GEAR_SPEEDS[gear + 1]!) gear += 1;

  const normalizedSpeed = Math.min(1, speed / Math.max(tuning.maxSpeed, 1));
  const torqueCurve = 0.78 + 0.34 * Math.sin(Math.min(1, normalizedSpeed * 1.16) * Math.PI);
  const limiter = Math.max(0, 1 - Math.max(0, normalizedSpeed - 0.9) * 10);
  const forwardDrive = throttle * tuning.engineForce * torqueCurve * limiter;
  const canReverse = brake > 0 && state.forwardSpeed < 1.15;
  const reverseForce = canReverse ? -brake * tuning.engineForce * 0.46 : 0;
  const gearStart = GEAR_SPEEDS[gear] ?? 0;
  const gearEnd = GEAR_SPEEDS[gear + 1] ?? tuning.maxSpeed;
  const gearFraction = Math.min(1, Math.max(0, (speed - gearStart) / Math.max(gearEnd - gearStart, 1)));
  const targetRpm = 1100 + gearFraction * 5700 + throttle * 450;

  output.driveForce = forwardDrive;
  output.reverseForce = reverseForce;
  output.wheelTorque = (forwardDrive + reverseForce) * wheelRadius * 0.25;
  output.rpm = Math.max(900, Math.min(7200, targetRpm));
  output.gear = state.forwardSpeed < -0.5 ? -1 : gear;
}

