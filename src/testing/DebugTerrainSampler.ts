import type * as THREE from 'three';
import type { SurfaceDefinition, SurfaceType, TerrainSample, TerrainSampler, TrackSample } from '../types/contracts';

const SURFACES: Record<SurfaceType, SurfaceDefinition> = {
  gravel: { type: 'gravel', grip: 1, lateralGrip: 0.88, rollingResistance: 0.018, suspensionRoughness: 0.28, wetness: 0, waterDepth: 0, dust: 0.72 },
  sand: { type: 'sand', grip: 0.72, lateralGrip: 0.62, rollingResistance: 0.065, suspensionRoughness: 0.2, wetness: 0, waterDepth: 0, dust: 1 },
  mud: { type: 'mud', grip: 0.58, lateralGrip: 0.5, rollingResistance: 0.082, suspensionRoughness: 0.46, wetness: 0.92, waterDepth: 0.04, dust: 0 },
  rock: { type: 'rock', grip: 1.12, lateralGrip: 1.02, rollingResistance: 0.028, suspensionRoughness: 0.9, wetness: 0.12, waterDepth: 0, dust: 0.18 },
  water: { type: 'water', grip: 0.55, lateralGrip: 0.58, rollingResistance: 0.13, suspensionRoughness: 0.32, wetness: 1, waterDepth: 0.28, dust: 0 },
};

/** Debug-only surface override while preserving the production terrain source of truth. */
export class DebugTerrainSampler implements TerrainSampler {
  forcedSurface: SurfaceType | null = null;

  constructor(private readonly source: TerrainSampler) {}

  get routeLength(): number { return this.source.routeLength; }
  sampleHeight(x: number, z: number): number { return this.source.sampleHeight(x, z); }
  sampleNormal(x: number, z: number, target?: THREE.Vector3): THREE.Vector3 { return this.source.sampleNormal(x, z, target); }
  sampleSurface(x: number, z: number): SurfaceDefinition { return this.forcedSurface ? SURFACES[this.forcedSurface] : this.source.sampleSurface(x, z); }
  sampleWaterDepth(x: number, z: number): number { return this.forcedSurface === 'water' ? SURFACES.water.waterDepth : this.source.sampleWaterDepth(x, z); }
  sampleTrackData(x: number, z: number, hintDistance?: number): TrackSample { return this.source.sampleTrackData(x, z, hintDistance); }
  sampleAt(x: number, z: number, hintDistance?: number): TerrainSample {
    const sample = this.source.sampleAt(x, z, hintDistance);
    if (this.forcedSurface) sample.surface = SURFACES[this.forcedSurface];
    return sample;
  }
  sampleRoute(distance: number, lateralOffset?: number, target?: THREE.Vector3): THREE.Vector3 { return this.source.sampleRoute(distance, lateralOffset, target); }
  sampleRouteTangent(distance: number, target?: THREE.Vector3): THREE.Vector3 { return this.source.sampleRouteTangent(distance, target); }
}
