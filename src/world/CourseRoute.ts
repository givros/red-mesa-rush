import * as THREE from 'three';
import type { SurfaceType, TrackSample, TrackSectionId } from '../types/contracts';

export const RED_MESA_WORLD_SEED = 0x4d455341;
export const TARGET_ROUTE_LENGTH_METRES = 5220;

const ROUTE_SAMPLE_COUNT = 4096;
const PROJECTION_CELL_SIZE = 128;
const TRACK_SAMPLE_POOL_SIZE = 96;
const UP = new THREE.Vector3(0, 1, 0);

interface SectionBlueprint {
  readonly id: TrackSectionId;
  readonly name: string;
  readonly nominalLength: number;
  readonly width: number;
  readonly surface: SurfaceType;
  readonly endHeight: number;
  readonly headings: readonly number[];
}

const SECTION_BLUEPRINTS: readonly SectionBlueprint[] = [
  {
    id: 'plateau',
    name: 'Plateau Starting Grid',
    nominalLength: 360,
    width: 30,
    surface: 'gravel',
    endHeight: 310,
    headings: [0, 0, 3, -3],
  },
  {
    id: 'descent',
    name: 'Fast Gravel Descent',
    nominalLength: 760,
    width: 23,
    surface: 'gravel',
    endHeight: 226,
    headings: [5, 12, 20, 8, -8, -16, -6, 4],
  },
  {
    id: 'switchbacks',
    name: 'Canyon Switchbacks',
    nominalLength: 810,
    width: 15,
    surface: 'gravel',
    endHeight: 146,
    headings: [42, 75, 100, 55, -5, -65, -100, -55, 5],
  },
  {
    id: 'rock-split',
    name: 'Rock-Crawl Shortcut Split',
    nominalLength: 520,
    width: 19,
    surface: 'gravel',
    endHeight: 121,
    headings: [15, 45, 70, 75, 50, 15, -5],
  },
  {
    id: 'river',
    name: 'Shallow River Crossing',
    nominalLength: 350,
    width: 25,
    surface: 'water',
    endHeight: 85,
    headings: [-12, -6, 0, 7],
  },
  {
    id: 'floodplain',
    name: 'Muddy Floodplain',
    nominalLength: 560,
    width: 34,
    surface: 'mud',
    endHeight: 78,
    headings: [15, 28, 35, 18, -2, -20, -30, -12],
  },
  {
    id: 'sand-wash',
    name: 'Sand Wash and Natural Jumps',
    nominalLength: 740,
    width: 25,
    surface: 'sand',
    endHeight: 69,
    headings: [-5, 2, 10, 18, 25, 12, 0, -12, -5],
  },
  {
    id: 'quarry',
    name: 'Abandoned Quarry Hairpin',
    nominalLength: 480,
    width: 15,
    surface: 'rock',
    endHeight: 69,
    headings: [5, 50, 100, 145, 175, 120, 60, 15],
  },
  {
    id: 'ridge',
    name: 'Final Ridge Sprint',
    nominalLength: 500,
    width: 19,
    surface: 'gravel',
    endHeight: 65,
    headings: [-15, -28, -20, -5, 10, 28, 18, 5],
  },
  {
    id: 'outpost',
    name: 'Finish Outpost',
    nominalLength: 260,
    width: 32,
    surface: 'gravel',
    endHeight: 40,
    headings: [0, -4, 0, 2],
  },
] as const;

const TOTAL_NOMINAL_LENGTH = SECTION_BLUEPRINTS.reduce(
  (sum, section) => sum + section.nominalLength,
  0,
);

export interface CourseSection {
  readonly id: TrackSectionId;
  readonly name: string;
  readonly startDistance: number;
  readonly endDistance: number;
  readonly length: number;
  readonly checkpointDistance: number;
  readonly width: number;
  readonly surface: SurfaceType;
}

export interface CourseCheckpoint {
  readonly index: number;
  readonly name: string;
  readonly section: TrackSectionId;
  readonly distance: number;
  readonly normalizedDistance: number;
  readonly width: number;
  readonly isFinish: boolean;
}

export interface RouteBranch {
  readonly id: 'rock-shortcut';
  readonly name: string;
  readonly startDistance: number;
  readonly endDistance: number;
  readonly length: number;
  readonly timeSavingMetres: number;
  readonly width: number;
  sample(distance: number, lateralOffset?: number, target?: THREE.Vector3): THREE.Vector3;
  sampleTangent(distance: number, target?: THREE.Vector3): THREE.Vector3;
}

interface MutableTrackSample extends TrackSample {
  center: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
}

interface RouteArrays {
  readonly positions: Float32Array;
  readonly tangents: Float32Array;
  readonly rights: Float32Array;
  readonly widths: Float32Array;
  readonly routeDistances: Float64Array;
  readonly count: number;
}

interface MutableProjection {
  distanceSq: number;
  distance: number;
  normalizedDistance: number;
  centerX: number;
  centerY: number;
  centerZ: number;
  tangentX: number;
  tangentY: number;
  tangentZ: number;
  rightX: number;
  rightY: number;
  rightZ: number;
  width: number;
  lateralOffset: number;
  sectionIndex: number;
  surface: SurfaceType;
  onShortcut: boolean;
}

class RockShortcut implements RouteBranch {
  readonly id = 'rock-shortcut' as const;
  readonly name = 'Needle Rock Crawl';
  readonly width = 8.5;
  readonly length: number;
  readonly timeSavingMetres: number;
  readonly arrays: RouteArrays;
  readonly bounds = new THREE.Box2();

  private readonly pointScratch = new THREE.Vector3();

  constructor(
    route: CourseRoute,
    readonly startDistance: number,
    readonly endDistance: number,
  ) {
    const start = route.sample(startDistance, 0, new THREE.Vector3());
    const end = route.sample(endDistance, 0, new THREE.Vector3());
    const direct = end.clone().sub(start);
    const right = new THREE.Vector3().crossVectors(UP, direct).setY(0).normalize();

    const points = [
      start,
      start.clone().lerp(end, 0.22).addScaledVector(right, -4),
      start.clone().lerp(end, 0.5).addScaledVector(right, -9).add(new THREE.Vector3(0, 4.2, 0)),
      start.clone().lerp(end, 0.78).addScaledVector(right, -4),
      end,
    ];
    const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5);
    curve.arcLengthDivisions = 512;

    const count = 256;
    const positions = new Float32Array((count + 1) * 3);
    const tangents = new Float32Array((count + 1) * 3);
    const rights = new Float32Array((count + 1) * 3);
    const widths = new Float32Array(count + 1);
    const routeDistances = new Float64Array(count + 1);
    let shortcutLength = 0;

    for (let i = 0; i <= count; i += 1) {
      const u = i / count;
      curve.getPointAt(u, this.pointScratch);
      const mappedDistance = THREE.MathUtils.lerp(startDistance, endDistance, u);
      const rockPulse = Math.sin(u * Math.PI * 8) * Math.sin(u * Math.PI) * 0.42;
      this.pointScratch.y += rockPulse;
      const offset = i * 3;
      positions[offset] = this.pointScratch.x;
      positions[offset + 1] = this.pointScratch.y;
      positions[offset + 2] = this.pointScratch.z;
      widths[i] = this.width;
      routeDistances[i] = mappedDistance;
      if (i > 0) {
        const previous = offset - 3;
        shortcutLength += Math.hypot(
          positions[offset] - positions[previous],
          positions[offset + 1] - positions[previous + 1],
          positions[offset + 2] - positions[previous + 2],
        );
      }
      this.bounds.expandByPoint(new THREE.Vector2(this.pointScratch.x, this.pointScratch.z));
    }

    fillDirections(positions, tangents, rights, count);
    this.length = shortcutLength;
    this.timeSavingMetres = Math.max(0, endDistance - startDistance - shortcutLength);
    this.arrays = { positions, tangents, rights, widths, routeDistances, count };
    this.bounds.expandByScalar(this.width + 18);
  }

  sample(distance: number, lateralOffset = 0, target = new THREE.Vector3()): THREE.Vector3 {
    const u = THREE.MathUtils.clamp(
      (distance - this.startDistance) / Math.max(1, this.endDistance - this.startDistance),
      0,
      1,
    );
    sampleArrays(this.arrays, u, lateralOffset, target);
    return target;
  }

  sampleTangent(distance: number, target = new THREE.Vector3()): THREE.Vector3 {
    const u = THREE.MathUtils.clamp(
      (distance - this.startDistance) / Math.max(1, this.endDistance - this.startDistance),
      0,
      1,
    );
    sampleArrayDirection(this.arrays.tangents, this.arrays.count, u, target);
    return target;
  }
}

/**
 * Deterministic, arc-length sampled representation of the complete Red Mesa stage.
 * Runtime queries use typed arrays and numeric spatial cells; the Catmull-Rom curve is
 * only evaluated once during construction.
 */
export class CourseRoute {
  readonly routeLength: number;
  readonly sections: readonly CourseSection[];
  readonly checkpoints: readonly CourseCheckpoint[];
  readonly shortcut: RouteBranch;
  readonly startDistanceBySection: Readonly<Record<TrackSectionId, number>>;

  private readonly arrays: RouteArrays;
  private readonly sectionEndDistances: Float64Array;
  private readonly sectionById: Readonly<Record<TrackSectionId, CourseSection>>;
  private readonly rockSectionIndex: number;
  private readonly projectionCells = new Map<number, Int32Array>();
  private readonly samplePool: MutableTrackSample[];
  private samplePoolCursor = 0;
  private readonly mainProjection = createProjection();
  private readonly shortcutProjection = createProjection();

  constructor() {
    const { points, sectionFractions } = createAuthoredControlPoints();
    const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5);
    curve.arcLengthDivisions = 8192;

    for (let pass = 0; pass < 3; pass += 1) {
      const horizontalScale = TARGET_ROUTE_LENGTH_METRES / curve.getLength();
      for (const point of points) {
        point.x *= horizontalScale;
        point.z *= horizontalScale;
      }
      curve.updateArcLengths();
    }

    const positions = new Float32Array((ROUTE_SAMPLE_COUNT + 1) * 3);
    const tangents = new Float32Array((ROUTE_SAMPLE_COUNT + 1) * 3);
    const rights = new Float32Array((ROUTE_SAMPLE_COUNT + 1) * 3);
    const widths = new Float32Array(ROUTE_SAMPLE_COUNT + 1);
    const routeDistances = new Float64Array(ROUTE_SAMPLE_COUNT + 1);
    const point = new THREE.Vector3();
    let accumulatedDistance = 0;

    for (let i = 0; i <= ROUTE_SAMPLE_COUNT; i += 1) {
      const u = i / ROUTE_SAMPLE_COUNT;
      curve.getPointAt(u, point);
      const sectionIndex = sectionIndexFromFraction(sectionFractions, u);
      const sectionStart = sectionFractions[sectionIndex] ?? 0;
      const sectionEnd = sectionFractions[sectionIndex + 1] ?? 1;
      const localT = THREE.MathUtils.clamp((u - sectionStart) / Math.max(0.0001, sectionEnd - sectionStart), 0, 1);
      point.y += authoredRoadProfile(SECTION_BLUEPRINTS[sectionIndex]!.id, localT);

      const offset = i * 3;
      positions[offset] = point.x;
      positions[offset + 1] = point.y;
      positions[offset + 2] = point.z;
      widths[i] = SECTION_BLUEPRINTS[sectionIndex]!.width;

      if (i > 0) {
        const previous = offset - 3;
        accumulatedDistance += Math.hypot(
          positions[offset] - positions[previous],
          positions[offset + 1] - positions[previous + 1],
          positions[offset + 2] - positions[previous + 2],
        );
      }
      routeDistances[i] = accumulatedDistance;
    }

    fillDirections(positions, tangents, rights, ROUTE_SAMPLE_COUNT);
    this.routeLength = accumulatedDistance;
    this.arrays = {
      positions,
      tangents,
      rights,
      widths,
      routeDistances,
      count: ROUTE_SAMPLE_COUNT,
    };

    this.sectionEndDistances = new Float64Array(SECTION_BLUEPRINTS.length);
    const sections: CourseSection[] = [];
    const starts = {} as Record<TrackSectionId, number>;
    for (let i = 0; i < SECTION_BLUEPRINTS.length; i += 1) {
      const blueprint = SECTION_BLUEPRINTS[i]!;
      const startIndex = Math.round(sectionFractions[i]! * ROUTE_SAMPLE_COUNT);
      const endIndex = Math.round(sectionFractions[i + 1]! * ROUTE_SAMPLE_COUNT);
      const startDistance = routeDistances[startIndex]!;
      const endDistance = i === SECTION_BLUEPRINTS.length - 1
        ? this.routeLength
        : routeDistances[endIndex]!;
      this.sectionEndDistances[i] = endDistance;
      starts[blueprint.id] = startDistance;
      sections.push(Object.freeze({
        id: blueprint.id,
        name: blueprint.name,
        startDistance,
        endDistance,
        length: endDistance - startDistance,
        checkpointDistance: i === SECTION_BLUEPRINTS.length - 1 ? endDistance : startDistance,
        width: blueprint.width,
        surface: blueprint.surface,
      }));
    }
    this.sections = Object.freeze(sections);
    this.startDistanceBySection = Object.freeze(starts);
    const sectionById = {} as Record<TrackSectionId, CourseSection>;
    for (const section of sections) sectionById[section.id] = section;
    this.sectionById = Object.freeze(sectionById);
    this.rockSectionIndex = sections.findIndex((section) => section.id === 'rock-split');

    const checkpoints: CourseCheckpoint[] = [];
    for (let i = 1; i < sections.length; i += 1) {
      const section = sections[i]!;
      checkpoints.push(Object.freeze({
        index: checkpoints.length,
        name: section.name,
        section: section.id,
        distance: section.startDistance,
        normalizedDistance: section.startDistance / this.routeLength,
        width: section.width,
        isFinish: false,
      }));
    }
    const finish = sections[sections.length - 1]!;
    checkpoints.push(Object.freeze({
      index: checkpoints.length,
      name: 'Red Mesa Finish',
      section: finish.id,
      distance: this.routeLength,
      normalizedDistance: 1,
      width: finish.width,
      isFinish: true,
    }));
    this.checkpoints = Object.freeze(checkpoints);

    const rockSection = this.getSection('rock-split');
    this.shortcut = new RockShortcut(
      this,
      rockSection.startDistance + rockSection.length * 0.12,
      rockSection.endDistance - rockSection.length * 0.1,
    );

    this.buildProjectionCells();
    this.samplePool = Array.from({ length: TRACK_SAMPLE_POOL_SIZE }, () => createTrackSample());
  }

  getSection(id: TrackSectionId): CourseSection {
    return this.sectionById[id];
  }

  getSectionAtDistance(distance: number): CourseSection {
    return this.sections[this.getSectionIndex(distance)]!;
  }

  getSectionStartDistance(id: TrackSectionId): number {
    return this.startDistanceBySection[id];
  }

  sample(distance: number, lateralOffset = 0, target = new THREE.Vector3()): THREE.Vector3 {
    const clamped = THREE.MathUtils.clamp(distance, 0, this.routeLength);
    const u = findDistanceU(this.arrays.routeDistances, this.arrays.count, clamped);
    sampleArrays(this.arrays, u, lateralOffset, target);
    return target;
  }

  sampleTangent(distance: number, target = new THREE.Vector3()): THREE.Vector3 {
    const clamped = THREE.MathUtils.clamp(distance, 0, this.routeLength);
    const u = findDistanceU(this.arrays.routeDistances, this.arrays.count, clamped);
    sampleArrayDirection(this.arrays.tangents, this.arrays.count, u, target);
    return target;
  }

  sampleRight(distance: number, target = new THREE.Vector3()): THREE.Vector3 {
    const clamped = THREE.MathUtils.clamp(distance, 0, this.routeLength);
    const u = findDistanceU(this.arrays.routeDistances, this.arrays.count, clamped);
    sampleArrayDirection(this.arrays.rights, this.arrays.count, u, target);
    return target;
  }

  sampleWidth(distance: number): number {
    const clamped = THREE.MathUtils.clamp(distance, 0, this.routeLength);
    const u = findDistanceU(this.arrays.routeDistances, this.arrays.count, clamped);
    const scaled = u * this.arrays.count;
    const index = Math.min(this.arrays.count - 1, Math.floor(scaled));
    return THREE.MathUtils.lerp(this.arrays.widths[index]!, this.arrays.widths[index + 1]!, scaled - index);
  }

  project(x: number, z: number, hintDistance?: number): TrackSample {
    const target = this.samplePool[this.samplePoolCursor]!;
    this.samplePoolCursor = (this.samplePoolCursor + 1) % this.samplePool.length;
    return this.projectInto(x, z, hintDistance, target);
  }

  projectInto(
    x: number,
    z: number,
    hintDistance: number | undefined,
    target: TrackSample,
  ): TrackSample {
    this.projectMain(x, z, hintDistance, this.mainProjection);
    const rockSection = this.getSection('rock-split');
    const mainNearRock = this.mainProjection.distance >= rockSection.startDistance - 80
      && this.mainProjection.distance <= rockSection.endDistance + 80;
    const bounds = (this.shortcut as RockShortcut).bounds;
    const shortcutNearby = bounds.containsPoint(SHARED_POINT_2D.set(x, z));

    let chosen = this.mainProjection;
    if (mainNearRock || shortcutNearby) {
      projectArrays(
        (this.shortcut as RockShortcut).arrays,
        x,
        z,
        0,
        (this.shortcut as RockShortcut).arrays.count - 1,
        this.shortcutProjection,
      );
      this.shortcutProjection.sectionIndex = this.rockSectionIndex;
      this.shortcutProjection.surface = 'rock';
      this.shortcutProjection.onShortcut = true;
      if (this.shortcutProjection.distanceSq < chosen.distanceSq) chosen = this.shortcutProjection;
    }

    target.distance = chosen.distance;
    target.normalizedDistance = chosen.distance / this.routeLength;
    target.center.set(chosen.centerX, chosen.centerY, chosen.centerZ);
    target.tangent.set(chosen.tangentX, chosen.tangentY, chosen.tangentZ);
    target.right.set(chosen.rightX, chosen.rightY, chosen.rightZ);
    target.width = chosen.width;
    target.lateralOffset = chosen.lateralOffset;
    target.section = this.sections[chosen.sectionIndex]!.id;
    target.surface = chosen.surface;
    return target;
  }

  private projectMain(x: number, z: number, hintDistance: number | undefined, target: MutableProjection): void {
    target.distanceSq = Number.POSITIVE_INFINITY;

    if (hintDistance !== undefined && Number.isFinite(hintDistance)) {
      const u = findDistanceU(
        this.arrays.routeDistances,
        this.arrays.count,
        THREE.MathUtils.clamp(hintDistance, 0, this.routeLength),
      );
      const centerIndex = Math.round(u * this.arrays.count);
      projectArrays(
        this.arrays,
        x,
        z,
        Math.max(0, centerIndex - 112),
        Math.min(this.arrays.count - 1, centerIndex + 112),
        target,
      );
      if (target.distanceSq < 180 * 180) {
        this.finishMainProjection(target);
        return;
      }
    }

    const cellX = Math.floor(x / PROJECTION_CELL_SIZE);
    const cellZ = Math.floor(z / PROJECTION_CELL_SIZE);
    let foundCell = false;
    for (let dz = -2; dz <= 2; dz += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        const indices = this.projectionCells.get(projectionCellKey(cellX + dx, cellZ + dz));
        if (!indices) continue;
        foundCell = true;
        for (let i = 0; i < indices.length; i += 1) {
          projectSingleSegment(this.arrays, indices[i]!, x, z, target);
        }
      }
    }

    if (target.distanceSq > PROJECTION_CELL_SIZE * PROJECTION_CELL_SIZE * 3.24) {
      for (let dz = -3; dz <= 3; dz += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          if (Math.abs(dx) !== 3 && Math.abs(dz) !== 3) continue;
          const indices = this.projectionCells.get(projectionCellKey(cellX + dx, cellZ + dz));
          if (!indices) continue;
          foundCell = true;
          for (let i = 0; i < indices.length; i += 1) {
            projectSingleSegment(this.arrays, indices[i]!, x, z, target);
          }
        }
      }
    }

    if (!foundCell || !Number.isFinite(target.distanceSq)
      || target.distanceSq > PROJECTION_CELL_SIZE * PROJECTION_CELL_SIZE * 10.24) {
      let bestCoarseIndex = 0;
      let bestCoarseDistanceSq = Number.POSITIVE_INFINITY;
      for (let index = 0; index < this.arrays.count; index += 24) {
        const offset = index * 3;
        const dx = x - this.arrays.positions[offset]!;
        const dz = z - this.arrays.positions[offset + 2]!;
        const distanceSq = dx * dx + dz * dz;
        if (distanceSq < bestCoarseDistanceSq) {
          bestCoarseDistanceSq = distanceSq;
          bestCoarseIndex = index;
        }
      }
      projectArrays(
        this.arrays,
        x,
        z,
        Math.max(0, bestCoarseIndex - 32),
        Math.min(this.arrays.count - 1, bestCoarseIndex + 32),
        target,
      );
    }

    this.finishMainProjection(target);
  }

  private finishMainProjection(target: MutableProjection): void {
    target.sectionIndex = this.getSectionIndex(target.distance);
    const section = this.sections[target.sectionIndex]!;
    target.surface = section.surface;
    target.onShortcut = false;
  }

  private getSectionIndex(distance: number): number {
    const clamped = THREE.MathUtils.clamp(distance, 0, this.routeLength);
    let low = 0;
    let high = this.sectionEndDistances.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (clamped < this.sectionEndDistances[middle]!) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  private buildProjectionCells(): void {
    const builders = new Map<number, number[]>();
    for (let index = 0; index < this.arrays.count; index += 1) {
      const offset = index * 3;
      const next = offset + 3;
      const minX = Math.floor(Math.min(this.arrays.positions[offset]!, this.arrays.positions[next]!) / PROJECTION_CELL_SIZE);
      const maxX = Math.floor(Math.max(this.arrays.positions[offset]!, this.arrays.positions[next]!) / PROJECTION_CELL_SIZE);
      const minZ = Math.floor(Math.min(this.arrays.positions[offset + 2]!, this.arrays.positions[next + 2]!) / PROJECTION_CELL_SIZE);
      const maxZ = Math.floor(Math.max(this.arrays.positions[offset + 2]!, this.arrays.positions[next + 2]!) / PROJECTION_CELL_SIZE);
      for (let cellZ = minZ; cellZ <= maxZ; cellZ += 1) {
        for (let cellX = minX; cellX <= maxX; cellX += 1) {
          const key = projectionCellKey(cellX, cellZ);
          const list = builders.get(key);
          if (list) list.push(index);
          else builders.set(key, [index]);
        }
      }
    }
    for (const [key, indices] of builders) this.projectionCells.set(key, Int32Array.from(indices));
  }
}

const SHARED_POINT_2D = new THREE.Vector2();

function createAuthoredControlPoints(): { points: THREE.Vector3[]; sectionFractions: number[] } {
  const points = [new THREE.Vector3(0, 320, 0)];
  let x = 0;
  let z = 0;
  let height = 320;

  for (const section of SECTION_BLUEPRINTS) {
    const startHeight = height;
    const stepLength = section.nominalLength / section.headings.length;
    for (let step = 0; step < section.headings.length; step += 1) {
      const angle = THREE.MathUtils.degToRad(section.headings[step]!);
      x += Math.sin(angle) * stepLength;
      z += Math.cos(angle) * stepLength;
      const t = (step + 1) / section.headings.length;
      const eased = t * t * (3 - 2 * t);
      height = THREE.MathUtils.lerp(startHeight, section.endHeight, eased);
      if (section.id === 'ridge') height += Math.sin(Math.PI * t) * 35;
      points.push(new THREE.Vector3(x, height, z));
    }
  }

  const sectionFractions = [0];
  let cumulativeLength = 0;
  for (const section of SECTION_BLUEPRINTS) {
    cumulativeLength += section.nominalLength;
    sectionFractions.push(cumulativeLength / TOTAL_NOMINAL_LENGTH);
  }
  sectionFractions[sectionFractions.length - 1] = 1;
  return { points, sectionFractions };
}

function authoredRoadProfile(section: TrackSectionId, t: number): number {
  if (section === 'sand-wash') {
    const rollingCrests = Math.sin(t * Math.PI * 9) * 0.7 * Math.sin(Math.PI * t);
    const tabletop = trapezoidPulse(t, 0.26, 0.33, 0.38, 0.44) * 4.2;
    const ravineLip = trapezoidPulse(t, 0.62, 0.68, 0.7, 0.715) * 5.6;
    const ravineBed = trapezoidPulse(t, 0.72, 0.75, 0.81, 0.86) * -5.2;
    const landing = trapezoidPulse(t, 0.82, 0.865, 0.89, 0.93) * 2.8;
    return rollingCrests + tabletop + ravineLip + ravineBed + landing;
  }
  if (section === 'rock-split') return Math.sin(t * Math.PI * 7) * Math.sin(Math.PI * t) * 0.38;
  if (section === 'switchbacks') return Math.sin(t * Math.PI * 8) * Math.sin(Math.PI * t) * 0.18;
  if (section === 'quarry') return Math.sin(t * Math.PI * 4) * Math.sin(Math.PI * t) * 0.22;
  return 0;
}

function trapezoidPulse(t: number, riseStart: number, topStart: number, topEnd: number, fallEnd: number): number {
  if (t <= riseStart || t >= fallEnd) return 0;
  if (t < topStart) return smoothstep(riseStart, topStart, t);
  if (t <= topEnd) return 1;
  return 1 - smoothstep(topEnd, fallEnd, t);
}

function sectionIndexFromFraction(fractions: readonly number[], fraction: number): number {
  for (let i = 1; i < fractions.length; i += 1) {
    if (fraction < fractions[i]!) return i - 1;
  }
  return SECTION_BLUEPRINTS.length - 1;
}

function fillDirections(
  positions: Float32Array,
  tangents: Float32Array,
  rights: Float32Array,
  count: number,
): void {
  for (let i = 0; i <= count; i += 1) {
    const previous = Math.max(0, i - 1) * 3;
    const next = Math.min(count, i + 1) * 3;
    let tx = positions[next]! - positions[previous]!;
    let ty = positions[next + 1]! - positions[previous + 1]!;
    let tz = positions[next + 2]! - positions[previous + 2]!;
    const tangentLength = Math.hypot(tx, ty, tz) || 1;
    tx /= tangentLength;
    ty /= tangentLength;
    tz /= tangentLength;

    let rx = tz;
    let rz = -tx;
    const rightLength = Math.hypot(rx, rz) || 1;
    rx /= rightLength;
    rz /= rightLength;

    const offset = i * 3;
    tangents[offset] = tx;
    tangents[offset + 1] = ty;
    tangents[offset + 2] = tz;
    rights[offset] = rx;
    rights[offset + 1] = 0;
    rights[offset + 2] = rz;
  }
}

function sampleArrays(arrays: RouteArrays, u: number, lateralOffset: number, target: THREE.Vector3): void {
  const scaled = THREE.MathUtils.clamp(u, 0, 1) * arrays.count;
  const index = Math.min(arrays.count - 1, Math.floor(scaled));
  const alpha = scaled - index;
  const offset = index * 3;
  const next = offset + 3;
  const rightX = THREE.MathUtils.lerp(arrays.rights[offset]!, arrays.rights[next]!, alpha);
  const rightZ = THREE.MathUtils.lerp(arrays.rights[offset + 2]!, arrays.rights[next + 2]!, alpha);
  const rightLength = Math.hypot(rightX, rightZ) || 1;
  target.set(
    THREE.MathUtils.lerp(arrays.positions[offset]!, arrays.positions[next]!, alpha) + lateralOffset * rightX / rightLength,
    THREE.MathUtils.lerp(arrays.positions[offset + 1]!, arrays.positions[next + 1]!, alpha),
    THREE.MathUtils.lerp(arrays.positions[offset + 2]!, arrays.positions[next + 2]!, alpha) + lateralOffset * rightZ / rightLength,
  );
}

function sampleArrayDirection(array: Float32Array, count: number, u: number, target: THREE.Vector3): void {
  const scaled = THREE.MathUtils.clamp(u, 0, 1) * count;
  const index = Math.min(count - 1, Math.floor(scaled));
  const alpha = scaled - index;
  const offset = index * 3;
  const next = offset + 3;
  target.set(
    THREE.MathUtils.lerp(array[offset]!, array[next]!, alpha),
    THREE.MathUtils.lerp(array[offset + 1]!, array[next + 1]!, alpha),
    THREE.MathUtils.lerp(array[offset + 2]!, array[next + 2]!, alpha),
  ).normalize();
}

function findDistanceU(distances: Float64Array, count: number, distance: number): number {
  let low = 0;
  let high = count;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (distances[middle]! <= distance) low = middle;
    else high = middle;
  }
  const span = Math.max(0.000001, distances[high]! - distances[low]!);
  return (low + (distance - distances[low]!) / span) / count;
}

function projectArrays(
  arrays: RouteArrays,
  x: number,
  z: number,
  startSegment: number,
  endSegment: number,
  target: MutableProjection,
): void {
  target.distanceSq = Number.POSITIVE_INFINITY;
  for (let index = startSegment; index <= endSegment; index += 1) {
    projectSingleSegment(arrays, index, x, z, target);
  }
}

function projectSingleSegment(
  arrays: RouteArrays,
  index: number,
  x: number,
  z: number,
  target: MutableProjection,
): void {
  const offset = index * 3;
  const next = offset + 3;
  const ax = arrays.positions[offset]!;
  const az = arrays.positions[offset + 2]!;
  const bx = arrays.positions[next]!;
  const bz = arrays.positions[next + 2]!;
  const abx = bx - ax;
  const abz = bz - az;
  const lengthSq = abx * abx + abz * abz;
  const alpha = lengthSq > 0.000001
    ? THREE.MathUtils.clamp(((x - ax) * abx + (z - az) * abz) / lengthSq, 0, 1)
    : 0;
  const centerX = ax + abx * alpha;
  const centerZ = az + abz * alpha;
  const dx = x - centerX;
  const dz = z - centerZ;
  const distanceSq = dx * dx + dz * dz;
  if (distanceSq >= target.distanceSq) return;

  let tangentX = THREE.MathUtils.lerp(arrays.tangents[offset]!, arrays.tangents[next]!, alpha);
  let tangentY = THREE.MathUtils.lerp(arrays.tangents[offset + 1]!, arrays.tangents[next + 1]!, alpha);
  let tangentZ = THREE.MathUtils.lerp(arrays.tangents[offset + 2]!, arrays.tangents[next + 2]!, alpha);
  const tangentLength = Math.hypot(tangentX, tangentY, tangentZ) || 1;
  tangentX /= tangentLength;
  tangentY /= tangentLength;
  tangentZ /= tangentLength;

  let rightX = THREE.MathUtils.lerp(arrays.rights[offset]!, arrays.rights[next]!, alpha);
  let rightZ = THREE.MathUtils.lerp(arrays.rights[offset + 2]!, arrays.rights[next + 2]!, alpha);
  const rightLength = Math.hypot(rightX, rightZ) || 1;
  rightX /= rightLength;
  rightZ /= rightLength;

  target.distanceSq = distanceSq;
  target.distance = THREE.MathUtils.lerp(arrays.routeDistances[index]!, arrays.routeDistances[index + 1]!, alpha);
  target.normalizedDistance = 0;
  target.centerX = centerX;
  target.centerY = THREE.MathUtils.lerp(arrays.positions[offset + 1]!, arrays.positions[next + 1]!, alpha);
  target.centerZ = centerZ;
  target.tangentX = tangentX;
  target.tangentY = tangentY;
  target.tangentZ = tangentZ;
  target.rightX = rightX;
  target.rightY = 0;
  target.rightZ = rightZ;
  target.width = THREE.MathUtils.lerp(arrays.widths[index]!, arrays.widths[index + 1]!, alpha);
  target.lateralOffset = dx * rightX + dz * rightZ;
}

function createProjection(): MutableProjection {
  return {
    distanceSq: Number.POSITIVE_INFINITY,
    distance: 0,
    normalizedDistance: 0,
    centerX: 0,
    centerY: 0,
    centerZ: 0,
    tangentX: 0,
    tangentY: 0,
    tangentZ: 1,
    rightX: 1,
    rightY: 0,
    rightZ: 0,
    width: 20,
    lateralOffset: 0,
    sectionIndex: 0,
    surface: 'gravel',
    onShortcut: false,
  };
}

function createTrackSample(): MutableTrackSample {
  return {
    distance: 0,
    normalizedDistance: 0,
    center: new THREE.Vector3(),
    tangent: new THREE.Vector3(0, 0, 1),
    right: new THREE.Vector3(1, 0, 0),
    width: 20,
    lateralOffset: 0,
    section: 'plateau',
    surface: 'gravel',
  };
}

function projectionCellKey(x: number, z: number): number {
  return (x + 32768) * 65536 + z + 32768;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = THREE.MathUtils.clamp((value - edge0) / Math.max(0.000001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
