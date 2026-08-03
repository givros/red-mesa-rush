import type { SurfaceDefinition, SurfaceType } from '../types/contracts';

export interface TireForceInput {
  longitudinalSpeed: number;
  lateralSpeed: number;
  wheelLinearSpeed: number;
  requestedDriveForce: number;
  requestedBrakeForce: number;
  normalForce: number;
  frontWheel: boolean;
  handbrake: boolean;
  handbrakeGrip: number;
  surface: SurfaceDefinition;
}

export interface TireForceOutput {
  longitudinalForce: number;
  lateralForce: number;
  longitudinalSlip: number;
  lateralSlip: number;
  rollingResistance: number;
}

const SURFACE_GRIP_SCALE: Readonly<Record<SurfaceType, number>> = {
  gravel: 0.96,
  sand: 0.78,
  mud: 0.63,
  rock: 1.08,
  water: 0.66,
};

/**
 * Compact combined-slip tire approximation. It deliberately saturates early,
 * making a slide progressive and legible instead of producing a sudden spin.
 */
export function evaluateTireForces(input: TireForceInput, output: TireForceOutput): void {
  const speedReference = Math.max(3, Math.abs(input.longitudinalSpeed));
  const longitudinalSlip = (input.wheelLinearSpeed - input.longitudinalSpeed) / speedReference;
  const lateralSlip = Math.atan2(input.lateralSpeed, Math.abs(input.longitudinalSpeed) + 2.5);
  const surfaceScale = SURFACE_GRIP_SCALE[input.surface.type];
  const baseGrip = Math.max(0.08, input.surface.grip * surfaceScale);
  const rearHandbrakeScale = input.handbrake && !input.frontWheel
    ? Math.max(0.12, Math.min(0.8, input.handbrakeGrip))
    : 1;
  const longitudinalLimit = input.normalForce * baseGrip;
  const lateralLimit = input.normalForce * Math.max(0.08, input.surface.lateralGrip * surfaceScale) * rearHandbrakeScale;

  const brakeDirection = Math.abs(input.longitudinalSpeed) > 0.15 ? Math.sign(input.longitudinalSpeed) : 0;
  const demandedLongitudinal = input.requestedDriveForce - input.requestedBrakeForce * brakeDirection;
  let longitudinalForce = Math.max(-longitudinalLimit, Math.min(longitudinalLimit, demandedLongitudinal));

  // Low-speed lateral authority is softened to prevent stationary snap rotation.
  const cornerStiffness = input.normalForce * (input.frontWheel ? 2.7 : 2.45);
  let lateralForce = Math.max(-lateralLimit, Math.min(lateralLimit, -lateralSlip * cornerStiffness));

  // Friction ellipse: drive/brake and cornering share the same contact patch.
  const longitudinalRatio = longitudinalForce / Math.max(longitudinalLimit, 1);
  const lateralRatio = lateralForce / Math.max(lateralLimit, 1);
  const combined = Math.sqrt(longitudinalRatio * longitudinalRatio + lateralRatio * lateralRatio);
  if (combined > 1) {
    longitudinalForce /= combined;
    lateralForce /= combined;
  }

  const resistanceScale = input.surface.rollingResistance * (1 + input.surface.waterDepth * 2.4);
  const rollingResistance = resistanceScale * input.normalForce;

  output.longitudinalForce = longitudinalForce;
  output.lateralForce = lateralForce;
  output.longitudinalSlip = Math.max(-2.5, Math.min(2.5, longitudinalSlip));
  output.lateralSlip = Math.max(-1.4, Math.min(1.4, lateralSlip));
  output.rollingResistance = rollingResistance;
}
