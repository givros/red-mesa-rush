export interface SuspensionInput {
  /** Current spring length in metres, measured from chassis hardpoint to wheel centre. */
  length: number;
  previousCompression: number;
  restLength: number;
  travel: number;
  springRate: number;
  damperRate: number;
  preloadForce: number;
  deltaSeconds: number;
}

export interface SuspensionOutput {
  /** Normalized visible travel: 0 is full droop, 1 is fully compressed. */
  compression: number;
  compressionVelocity: number;
  force: number;
  bottomedOut: boolean;
}

/**
 * Evaluates one arcade coil-over. The spring still follows Hooke's law, while a
 * static preload prevents the chassis having to fall through half its travel
 * before the tires can support the vehicle.
 */
export function evaluateSuspension(input: SuspensionInput, output: SuspensionOutput): void {
  const halfTravel = input.travel * 0.5;
  const minimumLength = input.restLength - halfTravel;
  const maximumLength = input.restLength + halfTravel;
  const clampedLength = Math.min(maximumLength, Math.max(minimumLength, input.length));
  const compression = (maximumLength - clampedLength) / Math.max(input.travel, 0.001);
  const compressionVelocity = (compression - input.previousCompression) / Math.max(input.deltaSeconds, 0.0001);
  const displacement = input.restLength - clampedLength;
  const springForce = input.preloadForce + displacement * input.springRate;
  const dampingForce = compressionVelocity * input.travel * input.damperRate;

  output.compression = compression;
  output.compressionVelocity = compressionVelocity;
  output.force = Math.max(0, springForce + dampingForce);
  output.bottomedOut = input.length <= minimumLength + 0.015;
}

