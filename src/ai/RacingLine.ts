import * as THREE from 'three';
import type { TerrainSampler, TrackSectionId, VehicleState } from '../types/contracts';
import type { AIPersonality } from './AIPersonality';

export interface RacingLineTarget {
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  distance: number;
  lateralOffset: number;
  section: TrackSectionId;
  width: number;
  usingAlternateRoute: boolean;
}

export interface AlternateRacingRoute {
  readonly startDistance: number;
  readonly endDistance: number;
  readonly width: number;
  sample(distance: number, lateralOffset?: number, target?: THREE.Vector3): THREE.Vector3;
  sampleTangent(distance: number, target?: THREE.Vector3): THREE.Vector3;
}

/** Spline guidance only: the output is a look-ahead target, never a transform. */
export class RacingLine {
  private readonly routePoint = new THREE.Vector3();

  constructor(
    private readonly terrain: TerrainSampler,
    private readonly personality: AIPersonality,
    private readonly alternateRockRoute?: AlternateRacingRoute,
  ) {}

  sample(
    vehicle: VehicleState,
    lookAheadDistance: number,
    dynamicLineBias: number,
    target: RacingLineTarget,
  ): void {
    const distance = THREE.MathUtils.clamp(
      vehicle.routeDistance + lookAheadDistance,
      0,
      this.terrain.routeLength,
    );
    this.terrain.sampleRoute(distance, 0, this.routePoint);
    const track = this.terrain.sampleTrackData(this.routePoint.x, this.routePoint.z, distance);
    const useAlternate = this.personality.id === 'aggressive'
      && this.alternateRockRoute !== undefined
      && distance >= this.alternateRockRoute.startDistance
      && distance <= this.alternateRockRoute.endDistance;
    const lineWidth = useAlternate ? this.alternateRockRoute!.width : track.width;
    const lineRatio = (useAlternate ? dynamicLineBias : this.sectionLineRatio(track.section, distance) + dynamicLineBias);
    const maximumOffset = lineWidth * 0.38;
    const lateralOffset = THREE.MathUtils.clamp(lineRatio * lineWidth, -maximumOffset, maximumOffset);

    if (useAlternate) {
      this.alternateRockRoute!.sample(distance, lateralOffset, target.point);
      this.alternateRockRoute!.sampleTangent(distance, target.tangent).normalize();
    } else {
      this.terrain.sampleRoute(distance, lateralOffset, target.point);
      this.terrain.sampleRouteTangent(distance, target.tangent).normalize();
    }
    target.distance = distance;
    target.lateralOffset = lateralOffset;
    target.section = track.section;
    target.width = lineWidth;
    target.usingAlternateRoute = useAlternate;
  }

  samplePathPoint(
    distance: number,
    lateralOffset: number,
    useAlternateRoute: boolean,
    target: THREE.Vector3,
  ): THREE.Vector3 {
    if (
      useAlternateRoute
      && this.alternateRockRoute
      && distance >= this.alternateRockRoute.startDistance
      && distance <= this.alternateRockRoute.endDistance
    ) return this.alternateRockRoute.sample(distance, lateralOffset, target);
    return this.terrain.sampleRoute(distance, lateralOffset, target);
  }

  private sectionLineRatio(section: TrackSectionId, distance: number): number {
    const wander = Math.sin(distance * 0.026 + personalityPhase(this.personality.id))
      * this.personality.lineWander;
    switch (section) {
      case 'rock-split':
        return this.personality.rockSplitOffsetRatio + wander * 0.35;
      case 'switchbacks':
        return Math.sin(distance * 0.045) * 0.18 + wander * 0.3;
      case 'river':
        return this.personality.id === 'clean' ? -0.1 : 0.08 + wander * 0.25;
      case 'sand-wash':
        return wander;
      case 'quarry':
        return Math.sin(distance * 0.033) * 0.13 + wander * 0.4;
      case 'ridge':
        return wander * 0.25;
      case 'plateau':
      case 'descent':
      case 'floodplain':
      case 'outpost':
        return wander * 0.45;
    }
  }
}

function personalityPhase(id: AIPersonality['id']): number {
  switch (id) {
    case 'aggressive': return 0.8;
    case 'clean': return 2.6;
    case 'erratic': return 4.4;
  }
}
