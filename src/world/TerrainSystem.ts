import * as THREE from 'three';
import { SeededRandom } from '../core/SeededRandom';
import type {
  QualitySettings,
  SurfaceDefinition,
  SurfaceType,
  TerrainSample,
  TerrainSampler,
  TrackSample,
  TrackSectionId,
} from '../types/contracts';
import {
  CourseRoute,
  RED_MESA_WORLD_SEED,
  type CourseCheckpoint,
  type CourseSection,
  type RouteBranch,
} from './CourseRoute';
import { WorldMaterials } from './WorldMaterials';

const NORMAL_EPSILON = 1.6;
const TERRAIN_SAMPLE_POOL_SIZE = 96;
const NORMAL_POOL_SIZE = 48;
const OBSTACLE_CELL_SIZE = 48;
const UP = new THREE.Vector3(0, 1, 0);

export const SURFACE_DEFINITIONS: Readonly<Record<SurfaceType, SurfaceDefinition>> = Object.freeze({
  gravel: Object.freeze({
    type: 'gravel', grip: 0.93, lateralGrip: 0.86, rollingResistance: 0.016,
    suspensionRoughness: 0.34, wetness: 0.08, waterDepth: 0, dust: 0.72,
  }),
  sand: Object.freeze({
    type: 'sand', grip: 0.7, lateralGrip: 0.62, rollingResistance: 0.052,
    suspensionRoughness: 0.28, wetness: 0.02, waterDepth: 0, dust: 1,
  }),
  mud: Object.freeze({
    type: 'mud', grip: 0.58, lateralGrip: 0.5, rollingResistance: 0.045,
    suspensionRoughness: 0.42, wetness: 0.82, waterDepth: 0, dust: 0,
  }),
  rock: Object.freeze({
    type: 'rock', grip: 1.06, lateralGrip: 0.98, rollingResistance: 0.022,
    suspensionRoughness: 0.84, wetness: 0.12, waterDepth: 0, dust: 0.22,
  }),
  water: Object.freeze({
    type: 'water', grip: 0.67, lateralGrip: 0.6, rollingResistance: 0.082,
    suspensionRoughness: 0.5, wetness: 1, waterDepth: 0.32, dust: 0,
  }),
});

const WATER_SURFACE_BINS: readonly SurfaceDefinition[] = Object.freeze(
  Array.from({ length: 9 }, (_, index) => Object.freeze({
    ...SURFACE_DEFINITIONS.water,
    waterDepth: index * 0.05,
  })),
);

const SECTION_WALL_HEIGHTS: Readonly<Record<TrackSectionId, number>> = Object.freeze({
  plateau: 8,
  descent: 22,
  switchbacks: 48,
  'rock-split': 38,
  river: 24,
  floodplain: 7,
  'sand-wash': 16,
  quarry: 34,
  ridge: 22,
  outpost: 5,
});

const SECTION_ROUGHNESS: Readonly<Record<TrackSectionId, number>> = Object.freeze({
  plateau: 0.035,
  descent: 0.08,
  switchbacks: 0.12,
  'rock-split': 0.17,
  river: 0.13,
  floodplain: 0.11,
  'sand-wash': 0.2,
  quarry: 0.32,
  ridge: 0.14,
  outpost: 0.035,
});

export type WorldObstacleKind = 'boulder' | 'quarry-barrier' | 'timber-post';

export interface WorldObstacle {
  readonly id: string;
  readonly kind: WorldObstacleKind;
  readonly position: THREE.Vector3;
  readonly radius: number;
  readonly height: number;
  readonly section: TrackSectionId;
}

export interface TerrainSystemOptions {
  readonly seed?: number;
  readonly terrainHalfWidth?: number;
  readonly terrainChunkLength?: number;
  readonly buildVisuals?: boolean;
}

export interface WorldDiagnostics {
  readonly terrainChunks: number;
  readonly routeMeshes: number;
  readonly instancedMeshes: number;
  readonly instances: number;
  readonly geometries: number;
  readonly materials: number;
  readonly obstacleCount: number;
}

interface MutableTerrainSample extends TerrainSample {
  normal: THREE.Vector3;
  track: TrackSample;
}

interface PropTransform {
  x: number;
  y: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  sz: number;
}

/**
 * One authoritative terrain source for physics, AI, effects, audio, and visuals.
 * It is also a Three.Group, so integration can add the sampler itself to a scene.
 */
export class TerrainSystem extends THREE.Group implements TerrainSampler {
  readonly route: CourseRoute;
  readonly sections: readonly CourseSection[];
  readonly checkpoints: readonly CourseCheckpoint[];
  readonly obstacles: readonly WorldObstacle[];
  readonly materials: WorldMaterials;
  readonly seed: number;
  readonly terrainHalfWidth: number;
  readonly terrainChunkLength: number;
  readonly diagnostics: WorldDiagnostics;

  private readonly terrainSamplePool: MutableTerrainSample[];
  private readonly normalPool: THREE.Vector3[];
  private terrainPoolCursor = 0;
  private normalPoolCursor = 0;
  private readonly obstacleCells = new Map<number, readonly WorldObstacle[]>();
  private readonly obstacleIndices: ReadonlyMap<WorldObstacle, number>;
  private readonly obstacleQueryMarks: Uint32Array;
  private obstacleQueryGeneration = 0;
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private readonly foliageMeshes: Array<{ mesh: THREE.InstancedMesh; fullCount: number }> = [];
  private readonly optionalMidScenery: THREE.Object3D[] = [];
  private readonly optionalFarScenery: THREE.Object3D[] = [];
  private readonly pointScratch = new THREE.Vector3();
  private readonly pointScratchB = new THREE.Vector3();
  private readonly tangentScratch = new THREE.Vector3();
  private readonly rightScratch = new THREE.Vector3();
  private readonly normalScratch = new THREE.Vector3();
  private readonly quaternionScratch = new THREE.Quaternion();
  private readonly scaleScratch = new THREE.Vector3();
  private readonly matrixScratch = new THREE.Matrix4();
  private terrainChunkCount = 0;
  private routeMeshCount = 0;
  private instancedMeshCount = 0;
  private instanceCount = 0;

  constructor(options: TerrainSystemOptions = {}) {
    super();
    this.name = 'Red Mesa Rush World';
    this.seed = options.seed ?? RED_MESA_WORLD_SEED;
    this.terrainHalfWidth = options.terrainHalfWidth ?? 360;
    this.terrainChunkLength = options.terrainChunkLength ?? 260;
    this.route = new CourseRoute();
    this.sections = this.route.sections;
    this.checkpoints = this.route.checkpoints;
    this.materials = new WorldMaterials();

    this.terrainSamplePool = Array.from(
      { length: TERRAIN_SAMPLE_POOL_SIZE },
      () => createTerrainSample(),
    );
    this.normalPool = Array.from({ length: NORMAL_POOL_SIZE }, () => new THREE.Vector3(0, 1, 0));

    const generatedObstacles = this.generateObstacles();
    this.obstacles = Object.freeze(generatedObstacles);
    const obstacleIndices = new Map<WorldObstacle, number>();
    for (let i = 0; i < generatedObstacles.length; i += 1) obstacleIndices.set(generatedObstacles[i]!, i);
    this.obstacleIndices = obstacleIndices;
    this.obstacleQueryMarks = new Uint32Array(generatedObstacles.length);
    this.buildObstacleCells(generatedObstacles);

    if (options.buildVisuals ?? true) this.buildVisualWorld();
    this.diagnostics = Object.freeze({
      terrainChunks: this.terrainChunkCount,
      routeMeshes: this.routeMeshCount,
      instancedMeshes: this.instancedMeshCount,
      instances: this.instanceCount,
      geometries: this.ownedGeometries.size,
      materials: 20,
      obstacleCount: this.obstacles.length,
    });
  }

  get group(): THREE.Group {
    return this;
  }

  get routeLength(): number {
    return this.route.routeLength;
  }

  get shortcut(): RouteBranch {
    return this.route.shortcut;
  }

  /** Applies presentation-only density/LOD without touching the driveable world. */
  applyQuality(settings: Pick<QualitySettings, 'terrainLOD' | 'foliageDensity'>): void {
    const density = THREE.MathUtils.clamp(settings.foliageDensity, 0, 1);
    for (const entry of this.foliageMeshes) {
      entry.mesh.count = entry.fullCount === 0
        ? 0
        : Math.max(1, Math.round(entry.fullCount * density));
    }

    const terrainLOD = Math.round(settings.terrainLOD);
    for (const object of this.optionalMidScenery) object.visible = terrainLOD >= 2;
    for (const object of this.optionalFarScenery) object.visible = terrainLOD >= 3;
  }

  sampleHeight(x: number, z: number): number {
    const track = this.route.project(x, z);
    return this.heightWithTrack(x, z, track);
  }

  sampleNormal(x: number, z: number, target?: THREE.Vector3): THREE.Vector3 {
    const output = target ?? this.acquireNormal();
    const left = this.sampleHeight(x - NORMAL_EPSILON, z);
    const right = this.sampleHeight(x + NORMAL_EPSILON, z);
    const back = this.sampleHeight(x, z - NORMAL_EPSILON);
    const front = this.sampleHeight(x, z + NORMAL_EPSILON);
    output.set(left - right, NORMAL_EPSILON * 2, back - front).normalize();
    return output;
  }

  sampleSurface(x: number, z: number): SurfaceDefinition {
    const track = this.route.project(x, z);
    const waterDepth = this.waterDepthWithTrack(x, z, track);
    const type = this.surfaceTypeWithTrack(x, z, track, waterDepth);
    return getSurfaceDefinition(type, waterDepth);
  }

  sampleWaterDepth(x: number, z: number): number {
    const track = this.route.project(x, z);
    return this.waterDepthWithTrack(x, z, track);
  }

  sampleTrackData(x: number, z: number, hintDistance?: number): TrackSample {
    const track = this.route.project(x, z, hintDistance);
    const waterDepth = this.waterDepthWithTrack(x, z, track);
    track.surface = this.surfaceTypeWithTrack(x, z, track, waterDepth);
    return track;
  }

  sampleAt(x: number, z: number, hintDistance?: number): TerrainSample {
    const sample = this.terrainSamplePool[this.terrainPoolCursor]!;
    this.terrainPoolCursor = (this.terrainPoolCursor + 1) % this.terrainSamplePool.length;
    this.route.projectInto(x, z, hintDistance, sample.track);
    const waterDepth = this.waterDepthWithTrack(x, z, sample.track);
    sample.track.surface = this.surfaceTypeWithTrack(x, z, sample.track, waterDepth);
    sample.height = this.heightWithTrack(x, z, sample.track);
    this.sampleNormal(x, z, sample.normal);
    sample.slope = Math.acos(THREE.MathUtils.clamp(sample.normal.y, -1, 1));
    sample.surface = getSurfaceDefinition(sample.track.surface, waterDepth);
    sample.nearbyObstacleDistance = this.getNearbyObstacleDistance(x, z);
    return sample;
  }

  sampleRoute(distance: number, lateralOffset = 0, target = new THREE.Vector3()): THREE.Vector3 {
    this.route.sample(distance, lateralOffset, target);
    target.y = this.sampleHeight(target.x, target.z);
    return target;
  }

  sampleRouteTangent(distance: number, target = new THREE.Vector3()): THREE.Vector3 {
    return this.route.sampleTangent(distance, target);
  }

  getNearbyObstacleDistance(x: number, z: number): number {
    const cellX = Math.floor(x / OBSTACLE_CELL_SIZE);
    const cellZ = Math.floor(z / OBSTACLE_CELL_SIZE);
    let nearest = Number.POSITIVE_INFINITY;
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const obstacles = this.obstacleCells.get(obstacleCellKey(cellX + dx, cellZ + dz));
        if (!obstacles) continue;
        for (const obstacle of obstacles) {
          const offsetX = x - obstacle.position.x;
          const offsetZ = z - obstacle.position.z;
          const edgeDistance = Math.max(0, Math.hypot(offsetX, offsetZ) - obstacle.radius);
          if (edgeDistance < nearest) nearest = edgeDistance;
        }
      }
    }
    return nearest;
  }

  queryNearbyObstacles(
    x: number,
    z: number,
    radius: number,
    target: WorldObstacle[],
  ): number {
    const cellRadius = Math.max(1, Math.ceil(radius / OBSTACLE_CELL_SIZE));
    const cellX = Math.floor(x / OBSTACLE_CELL_SIZE);
    const cellZ = Math.floor(z / OBSTACLE_CELL_SIZE);
    this.obstacleQueryGeneration = (this.obstacleQueryGeneration + 1) >>> 0;
    if (this.obstacleQueryGeneration === 0) {
      this.obstacleQueryMarks.fill(0);
      this.obstacleQueryGeneration = 1;
    }
    let count = 0;
    for (let dz = -cellRadius; dz <= cellRadius; dz += 1) {
      for (let dx = -cellRadius; dx <= cellRadius; dx += 1) {
        const obstacles = this.obstacleCells.get(obstacleCellKey(cellX + dx, cellZ + dz));
        if (!obstacles) continue;
        for (const obstacle of obstacles) {
          const obstacleIndex = this.obstacleIndices.get(obstacle);
          if (obstacleIndex === undefined
            || this.obstacleQueryMarks[obstacleIndex] === this.obstacleQueryGeneration) continue;
          this.obstacleQueryMarks[obstacleIndex] = this.obstacleQueryGeneration;
          const offsetX = x - obstacle.position.x;
          const offsetZ = z - obstacle.position.z;
          const reach = radius + obstacle.radius;
          if (offsetX * offsetX + offsetZ * offsetZ > reach * reach) continue;
          target[count] = obstacle;
          count += 1;
        }
      }
    }
    target.length = count;
    return count;
  }

  dispose(): void {
    for (const geometry of this.ownedGeometries) geometry.dispose();
    this.ownedGeometries.clear();
    this.materials.dispose();
    this.clear();
  }

  private acquireNormal(): THREE.Vector3 {
    const normal = this.normalPool[this.normalPoolCursor]!;
    this.normalPoolCursor = (this.normalPoolCursor + 1) % this.normalPool.length;
    return normal;
  }

  private heightWithTrack(x: number, z: number, track: TrackSample): number {
    const halfWidth = track.width * 0.5;
    const lateralDistance = Math.abs(track.lateralOffset);
    const shoulder = track.section === 'floodplain' || track.section === 'plateau' ? 34 : 27;
    // Keep a broad, readable driving corridor around the ribbon. The distant
    // instanced mesas still provide canyon scale without turning the chase view
    // into an opaque wall at every bend.
    const conform = 1 - smoothstep(halfWidth * 0.96, halfWidth + shoulder, lateralDistance);
    const roughness = SECTION_ROUGHNESS[track.section];
    const highFrequency = this.fbm(x, z, 5.2, 2) * roughness;
    const washboard = Math.sin(track.distance * 0.19 + track.lateralOffset * 0.7) * roughness * 0.22;
    const crossfall = THREE.MathUtils.clamp(track.lateralOffset, -halfWidth, halfWidth)
      * (track.section === 'switchbacks' ? 0.018 : 0.006);
    let roadHeight = track.center.y + highFrequency + washboard + crossfall;

    const waterDepth = this.waterDepthWithTrack(x, z, track);
    if (waterDepth > 0) roadHeight -= waterDepth * 0.16;

    const wallHeight = SECTION_WALL_HEIGHTS[track.section];
    const outside = Math.max(0, lateralDistance - halfWidth);
    const wallRise = smoothstep(0, 76, outside) * wallHeight;
    const ridge = this.ridgedNoise(x, z, 92, 4) * 22;
    const fractured = this.fbm(x + 193.7, z - 71.2, 34, 4) * 9;
    const drainageSignal = Math.abs(this.fbm(x - 331.9, z + 118.1, 210, 3));
    const channel = Math.pow(Math.max(0, 1 - drainageSignal * 5.2), 2) * 22;
    const strataSource = track.center.y + wallRise + ridge + fractured - channel;
    const stratumHeight = 13;
    const stratumBase = Math.floor(strataSource / stratumHeight) * stratumHeight;
    const stratumPhase = (strataSource - stratumBase) / stratumHeight;
    const erodedStrata = stratumBase + smoothstep(0.12, 0.82, stratumPhase) * stratumHeight;
    const terraceBlend = track.section === 'floodplain' || track.section === 'outpost' ? 0.18 : 0.58;
    let rawHeight = THREE.MathUtils.lerp(strataSource, erodedStrata, terraceBlend);

    if (track.section === 'ridge') {
      const valleySide = smoothstep(28, 170, lateralDistance);
      rawHeight += track.lateralOffset > 0 ? -valleySide * 66 : valleySide * 26;
    } else if (track.section === 'floodplain') {
      rawHeight = track.center.y + this.fbm(x, z, 82, 3) * 5.5 - channel * 0.24;
    } else if (track.section === 'plateau' || track.section === 'outpost') {
      rawHeight = THREE.MathUtils.lerp(rawHeight, track.center.y + ridge * 0.34 + fractured * 0.28, 0.64);
    }

    return THREE.MathUtils.lerp(rawHeight, roadHeight, conform);
  }

  private waterDepthWithTrack(x: number, z: number, track: TrackSample): number {
    const section = this.route.getSection(track.section);
    const t = THREE.MathUtils.clamp((track.distance - section.startDistance) / Math.max(1, section.length), 0, 1);
    const lateral = Math.abs(track.lateralOffset);

    if (track.section === 'river') {
      const longitudinal = smoothPulse(t, 0.17, 0.28, 0.72, 0.84);
      const across = 1 - smoothstep(18, 34, lateral);
      const ripples = 0.035 * (0.5 + 0.5 * Math.sin(x * 0.17 + z * 0.11));
      return Math.max(0, longitudinal * across * (0.27 + ripples));
    }

    if (track.section === 'floodplain' && lateral < track.width * 0.48) {
      const basin = this.valueNoise(x - 19, z + 47, 22);
      const tireRut = Math.abs(Math.sin(track.lateralOffset * 0.7 + track.distance * 0.015));
      const puddle = smoothstep(0.48, 0.76, basin * 0.7 + tireRut * 0.3);
      return puddle * 0.12;
    }

    return 0;
  }

  private surfaceTypeWithTrack(
    x: number,
    z: number,
    track: TrackSample,
    waterDepth: number,
  ): SurfaceType {
    if (waterDepth > 0.035) return 'water';
    const halfWidth = track.width * 0.5;
    if (Math.abs(track.lateralOffset) <= halfWidth + 2.5) {
      switch (track.section) {
        case 'plateau':
        case 'descent':
        case 'switchbacks':
        case 'ridge':
        case 'outpost':
          return 'gravel';
        case 'rock-split':
          return track.surface === 'rock' ? 'rock' : 'gravel';
        case 'river':
          return 'rock';
        case 'floodplain':
          return 'mud';
        case 'sand-wash':
          return 'sand';
        case 'quarry':
          return 'rock';
      }
    }

    if (track.section === 'floodplain' || track.section === 'river') return 'mud';
    if (track.section === 'sand-wash') return 'sand';
    const exposed = this.ridgedNoise(x, z, 58, 3);
    return exposed > 0.52 || track.section === 'switchbacks' || track.section === 'quarry'
      ? 'rock'
      : 'gravel';
  }

  private valueNoise(x: number, z: number, scale: number): number {
    const scaledX = x / scale;
    const scaledZ = z / scale;
    const x0 = Math.floor(scaledX);
    const z0 = Math.floor(scaledZ);
    const tx = scaledX - x0;
    const tz = scaledZ - z0;
    const sx = tx * tx * (3 - 2 * tx);
    const sz = tz * tz * (3 - 2 * tz);
    const a = this.hash2(x0, z0);
    const b = this.hash2(x0 + 1, z0);
    const c = this.hash2(x0, z0 + 1);
    const d = this.hash2(x0 + 1, z0 + 1);
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(a, b, sx),
      THREE.MathUtils.lerp(c, d, sx),
      sz,
    );
  }

  private fbm(x: number, z: number, scale: number, octaves: number): number {
    let total = 0;
    let amplitude = 0.5;
    let frequencyScale = scale;
    let normalizer = 0;
    for (let octave = 0; octave < octaves; octave += 1) {
      total += this.valueNoise(x, z, frequencyScale) * amplitude;
      normalizer += amplitude;
      amplitude *= 0.52;
      frequencyScale *= 0.51;
    }
    return total / Math.max(0.0001, normalizer);
  }

  private ridgedNoise(x: number, z: number, scale: number, octaves: number): number {
    const noise = this.fbm(x, z, scale, octaves);
    const ridge = 1 - Math.abs(noise);
    return ridge * ridge;
  }

  private hash2(x: number, z: number): number {
    let hash = Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495) ^ this.seed;
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    hash = Math.imul(hash ^ (hash >>> 12), 0x297a2d39);
    return ((hash ^ (hash >>> 15)) >>> 0) / 2147483648 - 1;
  }

  private generateObstacles(): WorldObstacle[] {
    const random = new SeededRandom(this.seed ^ 0x524f434b);
    const obstacles: WorldObstacle[] = [];
    let distance = 58;
    let index = 0;
    while (distance < this.routeLength - 110) {
      const section = this.route.getSectionAtDistance(distance);
      const side = random.next() < 0.5 ? -1 : 1;
      const rockBias = section.id === 'switchbacks' || section.id === 'rock-split' || section.id === 'quarry';
      const lateral = side * (section.width * 0.5 + random.range(rockBias ? 5.5 : 12, rockBias ? 34 : 64));
      this.route.sample(distance + random.signed(8), lateral, this.pointScratch);
      const height = this.sampleHeight(this.pointScratch.x, this.pointScratch.z);
      const radius = random.range(rockBias ? 1.4 : 1.1, rockBias ? 4.4 : 3.2);
      obstacles.push(Object.freeze({
        id: `boulder-${index}`,
        kind: 'boulder' as const,
        position: new THREE.Vector3(this.pointScratch.x, height, this.pointScratch.z),
        radius,
        height: radius * random.range(1.1, 2.4),
        section: section.id,
      }));
      index += 1;
      distance += random.range(34, rockBias ? 52 : 74);
    }

    const quarry = this.route.getSection('quarry');
    for (let i = 0; i < 9; i += 1) {
      const routeDistance = THREE.MathUtils.lerp(quarry.startDistance + 35, quarry.endDistance - 24, i / 8);
      const side = i % 3 === 0 ? -1 : 1;
      const lateral = side * (this.route.sampleWidth(routeDistance) * 0.5 + 1.8);
      this.route.sample(routeDistance, lateral, this.pointScratch);
      const height = this.sampleHeight(this.pointScratch.x, this.pointScratch.z);
      obstacles.push(Object.freeze({
        id: `quarry-barrier-${i}`,
        kind: 'quarry-barrier' as const,
        position: new THREE.Vector3(this.pointScratch.x, height, this.pointScratch.z),
        radius: 1.7,
        height: 0.9,
        section: 'quarry' as const,
      }));
    }
    return obstacles;
  }

  private buildObstacleCells(obstacles: readonly WorldObstacle[]): void {
    const builders = new Map<number, WorldObstacle[]>();
    for (const obstacle of obstacles) {
      const minX = Math.floor((obstacle.position.x - obstacle.radius) / OBSTACLE_CELL_SIZE);
      const maxX = Math.floor((obstacle.position.x + obstacle.radius) / OBSTACLE_CELL_SIZE);
      const minZ = Math.floor((obstacle.position.z - obstacle.radius) / OBSTACLE_CELL_SIZE);
      const maxZ = Math.floor((obstacle.position.z + obstacle.radius) / OBSTACLE_CELL_SIZE);
      for (let z = minZ; z <= maxZ; z += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          const key = obstacleCellKey(x, z);
          const list = builders.get(key);
          if (list) list.push(obstacle);
          else builders.set(key, [obstacle]);
        }
      }
    }
    for (const [key, list] of builders) this.obstacleCells.set(key, Object.freeze(list));
  }

  private buildVisualWorld(): void {
    const playLayer = new THREE.Group();
    playLayer.name = 'World Play Layer';
    const nearLayer = new THREE.Group();
    nearLayer.name = 'World Near Layer';
    const midLayer = new THREE.Group();
    midLayer.name = 'World Mid Layer';
    const farLayer = new THREE.Group();
    farLayer.name = 'World Far Layer';
    this.add(playLayer, nearLayer, midLayer, farLayer);

    this.buildTerrainChunks(playLayer);
    this.buildQuarryGround(playLayer);
    this.buildRouteRibbons(playLayer);
    this.buildWater(playLayer);
    this.buildStartAndJumpLandmarks(playLayer, nearLayer);
    this.buildCheckpointGates(playLayer);
    this.buildTrackMarkers(nearLayer);
    this.buildRockField(nearLayer);
    this.buildVegetation(nearLayer);
    this.buildCliffLayers(midLayer, farLayer);
    this.buildQuarry(midLayer);
    this.buildOutpost(midLayer);
  }

  private buildStartAndJumpLandmarks(playParent: THREE.Group, nearParent: THREE.Group): void {
    const tileGeometry = this.registerGeometry(new THREE.BoxGeometry(1, 1, 1));
    const paleTiles = new THREE.InstancedMesh(tileGeometry, this.materials.canvas, 16);
    const darkTiles = new THREE.InstancedMesh(tileGeometry, this.materials.steel, 16);
    paleTiles.name = 'Plateau Start Grid Pale Tiles';
    darkTiles.name = 'Plateau Start Grid Ink Tiles';

    let paleIndex = 0;
    let darkIndex = 0;
    for (let row = 0; row < 4; row += 1) {
      const distance = 28 + row * 5.2;
      this.route.sample(distance, 0, this.pointScratch);
      this.route.sampleTangent(distance, this.tangentScratch);
      this.route.sampleRight(distance, this.rightScratch);
      const yaw = Math.atan2(this.tangentScratch.x, this.tangentScratch.z);
      for (let column = 0; column < 8; column += 1) {
        const lateral = (column - 3.5) * 2.3;
        const x = this.pointScratch.x + this.rightScratch.x * lateral;
        const z = this.pointScratch.z + this.rightScratch.z * lateral;
        const y = this.sampleHeight(x, z) + 0.08;
        const target = (row + column) % 2 === 0 ? paleTiles : darkTiles;
        const index = target === paleTiles ? paleIndex++ : darkIndex++;
        this.setInstanceTransform(target, index, x, y, z, yaw, 2.2, 0.08, 1.15);
      }
    }
    paleTiles.instanceMatrix.needsUpdate = true;
    darkTiles.instanceMatrix.needsUpdate = true;
    playParent.add(paleTiles, darkTiles);
    this.registerInstances(paleTiles.count);
    this.registerInstances(darkTiles.count);

    const gantryPosts = new THREE.InstancedMesh(tileGeometry, this.materials.steel, 2);
    const gantryTop = new THREE.InstancedMesh(tileGeometry, this.materials.warning, 1);
    gantryPosts.name = 'Plateau Ceremonial Start Gantry';
    gantryTop.name = 'Plateau Start Gantry Header';
    const gantryDistance = 54;
    this.route.sample(gantryDistance, 0, this.pointScratch);
    this.route.sampleTangent(gantryDistance, this.tangentScratch);
    this.route.sampleRight(gantryDistance, this.rightScratch);
    const gantryYaw = Math.atan2(this.tangentScratch.x, this.tangentScratch.z);
    const gantryHalfWidth = 17;
    for (let i = 0; i < 2; i += 1) {
      const side = i === 0 ? -1 : 1;
      const x = this.pointScratch.x + this.rightScratch.x * gantryHalfWidth * side;
      const z = this.pointScratch.z + this.rightScratch.z * gantryHalfWidth * side;
      const y = this.sampleHeight(x, z) + 3.7;
      this.setInstanceTransform(gantryPosts, i, x, y, z, gantryYaw, 0.48, 7.4, 0.48);
    }
    this.setInstanceTransform(
      gantryTop,
      0,
      this.pointScratch.x,
      this.sampleHeight(this.pointScratch.x, this.pointScratch.z) + 7.2,
      this.pointScratch.z,
      gantryYaw,
      gantryHalfWidth * 2 + 0.5,
      0.72,
      0.56,
    );
    gantryPosts.instanceMatrix.needsUpdate = true;
    gantryTop.instanceMatrix.needsUpdate = true;
    gantryPosts.castShadow = true;
    gantryTop.castShadow = true;
    nearParent.add(gantryPosts, gantryTop);
    this.registerInstances(gantryPosts.count);
    this.registerInstances(gantryTop.count);

    const sand = this.route.getSection('sand-wash');
    const takeoffDistances = [
      sand.startDistance + sand.length * 0.26,
      sand.startDistance + sand.length * 0.62,
    ];
    const takeoffBars = new THREE.InstancedMesh(tileGeometry, this.materials.warning, takeoffDistances.length);
    const jumpPosts = new THREE.InstancedMesh(tileGeometry, this.materials.checkpoint, takeoffDistances.length * 4);
    takeoffBars.name = 'Natural Jump Takeoff Chevrons';
    jumpPosts.name = 'Natural Jump Edge Beacons';
    let jumpPostIndex = 0;
    for (let i = 0; i < takeoffDistances.length; i += 1) {
      const distance = takeoffDistances[i]!;
      this.route.sample(distance, 0, this.pointScratch);
      this.route.sampleTangent(distance, this.tangentScratch);
      this.route.sampleRight(distance, this.rightScratch);
      const yaw = Math.atan2(this.tangentScratch.x, this.tangentScratch.z);
      const width = this.route.sampleWidth(distance);
      this.setInstanceTransform(
        takeoffBars,
        i,
        this.pointScratch.x,
        this.sampleHeight(this.pointScratch.x, this.pointScratch.z) + 0.1,
        this.pointScratch.z,
        yaw,
        width * 0.72,
        0.1,
        0.42,
      );
      for (let marker = 0; marker < 4; marker += 1) {
        const side = marker < 2 ? -1 : 1;
        const along = marker % 2 === 0 ? -2.8 : 2.8;
        const lateral = side * (width * 0.5 + 1.35);
        const x = this.pointScratch.x + this.rightScratch.x * lateral + this.tangentScratch.x * along;
        const z = this.pointScratch.z + this.rightScratch.z * lateral + this.tangentScratch.z * along;
        const ground = this.sampleHeight(x, z);
        this.setInstanceTransform(jumpPosts, jumpPostIndex, x, ground + 1.25, z, yaw, 0.22, 2.5, 0.22);
        jumpPostIndex += 1;
      }
    }
    takeoffBars.instanceMatrix.needsUpdate = true;
    jumpPosts.instanceMatrix.needsUpdate = true;
    playParent.add(takeoffBars);
    nearParent.add(jumpPosts);
    this.registerInstances(takeoffBars.count);
    this.registerInstances(jumpPosts.count);
  }

  private buildTerrainChunks(parent: THREE.Group): void {
    const chunkCount = Math.ceil(this.routeLength / this.terrainChunkLength);
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
      const start = chunkIndex * this.terrainChunkLength;
      const end = Math.min(this.routeLength, (chunkIndex + 1) * this.terrainChunkLength);
      const longitudinalSegments = Math.max(12, Math.ceil((end - start) / 11));
      const lateralSegments = 24;
      const rowSize = lateralSegments + 1;
      const vertexCount = (longitudinalSegments + 1) * rowSize;
      const positions = new Float32Array(vertexCount * 3);
      const colors = new Float32Array(vertexCount * 3);
      const indices = new Uint32Array(longitudinalSegments * lateralSegments * 6);

      for (let longitudinal = 0; longitudinal <= longitudinalSegments; longitudinal += 1) {
        const distance = THREE.MathUtils.lerp(start, end, longitudinal / longitudinalSegments);
        this.route.sample(distance, 0, this.pointScratch);
        this.route.sampleRight(distance, this.rightScratch);
        const visualHalfWidth = this.visualTerrainHalfWidth(distance);
        for (let lateralIndex = 0; lateralIndex <= lateralSegments; lateralIndex += 1) {
          // Concentrate the fixed vertex budget around the driveable ribbon.
          // Uniform 20–30 m cross-track spans bridged over the analytic road
          // surface and visually buried it beneath giant terrain triangles.
          const normalizedLateral = lateralIndex / lateralSegments * 2 - 1;
          const lateral = Math.sign(normalizedLateral)
            * visualHalfWidth
            * Math.pow(Math.abs(normalizedLateral), 1.72);
          const vertex = longitudinal * rowSize + lateralIndex;
          const offset = vertex * 3;
          const x = this.pointScratch.x + this.rightScratch.x * lateral;
          const z = this.pointScratch.z + this.rightScratch.z * lateral;
          const y = this.sampleHeight(x, z);
          positions[offset] = x;
          positions[offset + 1] = y;
          positions[offset + 2] = z;
          this.writeTerrainColor(colors, offset, x, z, y, lateral);
        }
      }

      let indexOffset = 0;
      for (let longitudinal = 0; longitudinal < longitudinalSegments; longitudinal += 1) {
        const cellDistance = THREE.MathUtils.lerp(
          start,
          end,
          (longitudinal + 0.5) / longitudinalSegments,
        );
        if (this.route.getSectionAtDistance(cellDistance).id === 'quarry') continue;
        for (let lateral = 0; lateral < lateralSegments; lateral += 1) {
          const a = longitudinal * rowSize + lateral;
          const b = a + rowSize;
          const centerX = (
            positions[a * 3]! + positions[(a + 1) * 3]!
            + positions[b * 3]! + positions[(b + 1) * 3]!
          ) * 0.25;
          const centerZ = (
            positions[a * 3 + 2]! + positions[(a + 1) * 3 + 2]!
            + positions[b * 3 + 2]! + positions[(b + 1) * 3 + 2]!
          ) * 0.25;
          const nearestTrack = this.route.project(centerX, centerZ);
          if (nearestTrack.section === 'quarry'
            && Math.abs(nearestTrack.distance - cellDistance) > 80) continue;
          indices[indexOffset] = a;
          indices[indexOffset + 1] = b;
          indices[indexOffset + 2] = a + 1;
          indices[indexOffset + 3] = a + 1;
          indices[indexOffset + 4] = b;
          indices[indexOffset + 5] = b + 1;
          indexOffset += 6;
        }
      }

      const geometry = this.registerGeometry(new THREE.BufferGeometry());
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.setIndex(new THREE.BufferAttribute(indices.subarray(0, indexOffset), 1));
      geometry.computeVertexNormals();
      this.overwriteGridBoundaryNormals(geometry, positions, longitudinalSegments, lateralSegments);
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, this.materials.terrain);
      mesh.name = `Terrain Chunk ${chunkIndex + 1}`;
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      parent.add(mesh);
      this.terrainChunkCount += 1;
    }
  }

  private buildQuarryGround(parent: THREE.Group): void {
    const quarry = this.route.getSection('quarry');
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let index = 0; index <= 64; index += 1) {
      const distance = THREE.MathUtils.lerp(quarry.startDistance, quarry.endDistance, index / 64);
      this.route.sample(distance, 0, this.pointScratch);
      minX = Math.min(minX, this.pointScratch.x);
      maxX = Math.max(maxX, this.pointScratch.x);
      minZ = Math.min(minZ, this.pointScratch.z);
      maxZ = Math.max(maxZ, this.pointScratch.z);
    }

    const margin = 52;
    minX -= margin;
    maxX += margin;
    minZ -= margin;
    maxZ += margin;
    const xSegments = Math.max(12, Math.ceil((maxX - minX) / 8));
    const zSegments = Math.max(12, Math.ceil((maxZ - minZ) / 8));
    const rowSize = xSegments + 1;
    const positions = new Float32Array((xSegments + 1) * (zSegments + 1) * 3);
    const colors = new Float32Array(positions.length);
    const indices = new Uint32Array(xSegments * zSegments * 6);

    for (let zIndex = 0; zIndex <= zSegments; zIndex += 1) {
      const z = THREE.MathUtils.lerp(minZ, maxZ, zIndex / zSegments);
      for (let xIndex = 0; xIndex <= xSegments; xIndex += 1) {
        const x = THREE.MathUtils.lerp(minX, maxX, xIndex / xSegments);
        const track = this.route.project(x, z);
        const vertex = zIndex * rowSize + xIndex;
        const offset = vertex * 3;
        // A quarry is a cut floor, not four overlapping route-relative hills.
        // The local route is intentionally near-level, so the nearest authored
        // centerline plus restrained rock noise produces one readable basin.
        const y = track.center.y - 0.55 + this.fbm(x + 41, z - 29, 34, 3) * 1.35;
        positions[offset] = x;
        positions[offset + 1] = y;
        positions[offset + 2] = z;
        this.writeTerrainColor(colors, offset, x, z, y, track.lateralOffset);
      }
    }

    fillGridIndices(indices, xSegments, zSegments);
    const geometry = this.registerGeometry(new THREE.BufferGeometry());
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, this.materials.terrain);
    mesh.name = 'Coherent Quarry Bowl Ground';
    mesh.receiveShadow = true;
    parent.add(mesh);
    this.terrainChunkCount += 1;
  }

  private visualTerrainHalfWidth(distance: number): number {
    const section = this.route.getSectionAtDistance(distance);
    const narrowWidth = section.id === 'switchbacks'
      ? 40
      : section.id === 'quarry'
        ? 18
        : this.terrainHalfWidth;
    if (narrowWidth === this.terrainHalfWidth) return narrowWidth;
    const edgeDistance = Math.min(distance - section.startDistance, section.endDistance - distance);
    // Folded hairpin sections need to reach their narrow visual shoulder
    // quickly; a long transition lets neighboring route strips overlap above
    // the chase camera even though the sampled driveable terrain is correct.
    const blend = smoothstep(0, 32, edgeDistance);
    return THREE.MathUtils.lerp(this.terrainHalfWidth, narrowWidth, blend);
  }

  private writeTerrainColor(
    target: Float32Array,
    offset: number,
    x: number,
    z: number,
    y: number,
    lateral: number,
  ): void {
    const strata = 0.84 + 0.16 * smoothstep(0.08, 0.72, positiveModulo(y, 13) / 13);
    const variation = 0.91 + this.valueNoise(x + 81, z - 22, 46) * 0.08;
    const distanceFade = smoothstep(this.terrainHalfWidth * 0.58, this.terrainHalfWidth, Math.abs(lateral));
    target[offset] = THREE.MathUtils.lerp(0.76, 0.48, distanceFade) * strata * variation;
    target[offset + 1] = THREE.MathUtils.lerp(0.31, 0.22, distanceFade) * strata * variation;
    target[offset + 2] = THREE.MathUtils.lerp(0.19, 0.25, distanceFade) * variation;
  }

  private buildRouteRibbons(parent: THREE.Group): void {
    for (const section of this.sections) {
      const geometry = this.createMainRibbonGeometry(section.startDistance, section.endDistance, section.width, 7);
      const material = section.id === 'river' ? this.materials.rock : this.materials.forSurface(section.surface);
      const ribbon = new THREE.Mesh(geometry, material);
      ribbon.name = `Track Ribbon - ${section.name}`;
      ribbon.receiveShadow = true;
      ribbon.position.y = 0.045;
      parent.add(ribbon);
      this.routeMeshCount += 1;
    }

    const shortcutGeometry = this.createShortcutRibbonGeometry();
    const shortcutMesh = new THREE.Mesh(shortcutGeometry, this.materials.rock);
    shortcutMesh.name = 'Needle Rock Crawl Shortcut';
    shortcutMesh.receiveShadow = true;
    shortcutMesh.position.y = 0.055;
    parent.add(shortcutMesh);
    this.routeMeshCount += 1;
  }

  private createMainRibbonGeometry(
    startDistance: number,
    endDistance: number,
    width: number,
    spacing: number,
  ): THREE.BufferGeometry {
    const longitudinalSegments = Math.max(2, Math.ceil((endDistance - startDistance) / spacing));
    const lateralSegments = 6;
    const rowSize = lateralSegments + 1;
    const positions = new Float32Array((longitudinalSegments + 1) * rowSize * 3);
    const uvs = new Float32Array((longitudinalSegments + 1) * rowSize * 2);
    const indices = new Uint32Array(longitudinalSegments * lateralSegments * 6);

    for (let longitudinal = 0; longitudinal <= longitudinalSegments; longitudinal += 1) {
      const alpha = longitudinal / longitudinalSegments;
      const distance = THREE.MathUtils.lerp(startDistance, endDistance, alpha);
      this.route.sample(distance, 0, this.pointScratch);
      this.route.sampleRight(distance, this.rightScratch);
      for (let lateralIndex = 0; lateralIndex <= lateralSegments; lateralIndex += 1) {
        const lateral = THREE.MathUtils.lerp(-width * 0.5, width * 0.5, lateralIndex / lateralSegments);
        const vertex = longitudinal * rowSize + lateralIndex;
        const positionOffset = vertex * 3;
        const uvOffset = vertex * 2;
        const x = this.pointScratch.x + this.rightScratch.x * lateral;
        const z = this.pointScratch.z + this.rightScratch.z * lateral;
        const y = this.sampleHeight(x, z);
        positions[positionOffset] = x;
        positions[positionOffset + 1] = y;
        positions[positionOffset + 2] = z;
        uvs[uvOffset] = lateralIndex / lateralSegments;
        uvs[uvOffset + 1] = distance * 0.05;
      }
    }
    fillGridIndices(indices, longitudinalSegments, lateralSegments);
    const geometry = this.registerGeometry(new THREE.BufferGeometry());
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    this.overwriteGridBoundaryNormals(geometry, positions, longitudinalSegments, lateralSegments);
    geometry.computeBoundingSphere();
    return geometry;
  }

  private createShortcutRibbonGeometry(): THREE.BufferGeometry {
    const branch = this.route.shortcut;
    const longitudinalSegments = Math.max(2, Math.ceil(branch.length / 4.5));
    const lateralSegments = 5;
    const rowSize = lateralSegments + 1;
    const positions = new Float32Array((longitudinalSegments + 1) * rowSize * 3);
    const indices = new Uint32Array(longitudinalSegments * lateralSegments * 6);

    for (let longitudinal = 0; longitudinal <= longitudinalSegments; longitudinal += 1) {
      const alpha = longitudinal / longitudinalSegments;
      const distance = THREE.MathUtils.lerp(branch.startDistance, branch.endDistance, alpha);
      branch.sample(distance, 0, this.pointScratch);
      branch.sampleTangent(distance, this.tangentScratch);
      this.rightScratch.crossVectors(UP, this.tangentScratch).setY(0).normalize();
      for (let lateralIndex = 0; lateralIndex <= lateralSegments; lateralIndex += 1) {
        const lateral = THREE.MathUtils.lerp(-branch.width * 0.5, branch.width * 0.5, lateralIndex / lateralSegments);
        const vertex = longitudinal * rowSize + lateralIndex;
        const offset = vertex * 3;
        const x = this.pointScratch.x + this.rightScratch.x * lateral;
        const z = this.pointScratch.z + this.rightScratch.z * lateral;
        const y = this.sampleHeight(x, z);
        positions[offset] = x;
        positions[offset + 1] = y;
        positions[offset + 2] = z;
      }
    }
    fillGridIndices(indices, longitudinalSegments, lateralSegments);
    const geometry = this.registerGeometry(new THREE.BufferGeometry());
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    this.overwriteGridBoundaryNormals(geometry, positions, longitudinalSegments, lateralSegments);
    geometry.computeBoundingSphere();
    return geometry;
  }

  private buildWater(parent: THREE.Group): void {
    const river = this.route.getSection('river');
    const start = river.startDistance + river.length * 0.17;
    const end = river.startDistance + river.length * 0.84;
    const longitudinalSegments = Math.max(8, Math.ceil((end - start) / 6));
    const lateralSegments = 8;
    const width = 46;
    const rowSize = lateralSegments + 1;
    const positions = new Float32Array((longitudinalSegments + 1) * rowSize * 3);
    const normals = new Float32Array(positions.length);
    const indices = new Uint32Array(longitudinalSegments * lateralSegments * 6);

    for (let longitudinal = 0; longitudinal <= longitudinalSegments; longitudinal += 1) {
      const distance = THREE.MathUtils.lerp(start, end, longitudinal / longitudinalSegments);
      this.route.sample(distance, 0, this.pointScratch);
      this.route.sampleRight(distance, this.rightScratch);
      const waterElevation = this.sampleHeight(this.pointScratch.x, this.pointScratch.z)
        + Math.max(0.18, this.sampleWaterDepth(this.pointScratch.x, this.pointScratch.z))
        + 0.02;
      for (let lateralIndex = 0; lateralIndex <= lateralSegments; lateralIndex += 1) {
        const lateral = THREE.MathUtils.lerp(-width * 0.5, width * 0.5, lateralIndex / lateralSegments);
        const vertex = longitudinal * rowSize + lateralIndex;
        const offset = vertex * 3;
        const x = this.pointScratch.x + this.rightScratch.x * lateral;
        const z = this.pointScratch.z + this.rightScratch.z * lateral;
        positions[offset] = x;
        // A water surface is planar across the channel. Following each bank's
        // terrain height produced jagged teal shards climbing the canyon walls.
        positions[offset + 1] = waterElevation;
        positions[offset + 2] = z;
        normals[offset] = 0;
        normals[offset + 1] = 1;
        normals[offset + 2] = 0;
      }
    }
    fillGridIndices(indices, longitudinalSegments, lateralSegments);
    const geometry = this.registerGeometry(new THREE.BufferGeometry());
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();
    const water = new THREE.Mesh(geometry, this.materials.water);
    water.name = 'Storm River Crossing';
    water.renderOrder = 3;
    parent.add(water);
    this.routeMeshCount += 1;

    const floodplain = this.route.getSection('floodplain');
    const puddleGeometry = this.registerGeometry(new THREE.CircleGeometry(1, 18));
    const puddles = new THREE.InstancedMesh(puddleGeometry, this.materials.water, 14);
    puddles.name = 'Floodplain Puddles';
    for (let i = 0; i < 14; i += 1) {
      const distance = floodplain.startDistance + floodplain.length * ((i + 0.65) / 15);
      const lateral = Math.sin(i * 2.17) * floodplain.width * 0.36;
      this.sampleRoute(distance, lateral, this.pointScratch);
      this.pointScratch.y += 0.11;
      this.quaternionScratch.setFromEuler(SHARED_EULER.set(-Math.PI / 2, 0, i * 0.71));
      this.scaleScratch.set(3.2 + (i % 4), 1.4 + (i % 3) * 0.55, 1);
      this.matrixScratch.compose(this.pointScratch, this.quaternionScratch, this.scaleScratch);
      puddles.setMatrixAt(i, this.matrixScratch);
    }
    puddles.instanceMatrix.needsUpdate = true;
    puddles.renderOrder = 3;
    parent.add(puddles);
    this.registerInstances(puddles.count);
  }

  private buildCheckpointGates(parent: THREE.Group): void {
    const unitBox = this.registerGeometry(new THREE.BoxGeometry(1, 1, 1));
    const posts = new THREE.InstancedMesh(unitBox, this.materials.checkpoint, this.checkpoints.length * 2);
    const crossbars = new THREE.InstancedMesh(unitBox, this.materials.checkpoint, this.checkpoints.length);
    posts.name = 'Checkpoint Gate Posts';
    crossbars.name = 'Checkpoint Gate Crossbars';

    let postIndex = 0;
    for (const checkpoint of this.checkpoints) {
      this.route.sample(checkpoint.distance, 0, this.pointScratch);
      this.route.sampleTangent(checkpoint.distance, this.tangentScratch);
      this.route.sampleRight(checkpoint.distance, this.rightScratch);
      const yaw = Math.atan2(this.tangentScratch.x, this.tangentScratch.z);
      const gateHalfWidth = checkpoint.width * 0.5 + 1.8;
      const gateHeight = checkpoint.isFinish ? 7.2 : 5.6;
      for (const side of [-1, 1]) {
        const x = this.pointScratch.x + this.rightScratch.x * gateHalfWidth * side;
        const z = this.pointScratch.z + this.rightScratch.z * gateHalfWidth * side;
        const y = this.sampleHeight(x, z) + gateHeight * 0.5;
        this.setInstanceTransform(posts, postIndex, x, y, z, yaw, 0.34, gateHeight, 0.34);
        postIndex += 1;
      }
      const centerY = this.sampleHeight(this.pointScratch.x, this.pointScratch.z) + gateHeight;
      this.setInstanceTransform(
        crossbars,
        checkpoint.index,
        this.pointScratch.x,
        centerY,
        this.pointScratch.z,
        yaw,
        gateHalfWidth * 2 + 0.35,
        0.38,
        0.42,
      );
    }
    posts.instanceMatrix.needsUpdate = true;
    crossbars.instanceMatrix.needsUpdate = true;
    posts.castShadow = true;
    crossbars.castShadow = true;
    parent.add(posts, crossbars);
    this.registerInstances(posts.count);
    this.registerInstances(crossbars.count);
  }

  private buildTrackMarkers(parent: THREE.Group): void {
    const spacing = 62;
    const pairCount = Math.floor(this.routeLength / spacing);
    const postGeometry = this.registerGeometry(new THREE.BoxGeometry(0.22, 1.45, 0.22));
    const capGeometry = this.registerGeometry(new THREE.BoxGeometry(0.34, 0.25, 0.34));
    const posts = new THREE.InstancedMesh(postGeometry, this.materials.steel, pairCount * 2);
    const caps = new THREE.InstancedMesh(capGeometry, this.materials.warning, pairCount * 2);
    posts.name = 'Track Edge Marker Posts';
    caps.name = 'Track Edge Marker Caps';
    let instance = 0;
    for (let pair = 0; pair < pairCount; pair += 1) {
      const distance = (pair + 0.5) * spacing;
      this.route.sample(distance, 0, this.pointScratch);
      this.route.sampleRight(distance, this.rightScratch);
      const edge = this.route.sampleWidth(distance) * 0.5 + 1.65;
      for (const side of [-1, 1]) {
        const x = this.pointScratch.x + this.rightScratch.x * edge * side;
        const z = this.pointScratch.z + this.rightScratch.z * edge * side;
        const ground = this.sampleHeight(x, z);
        this.setInstanceTransform(posts, instance, x, ground + 0.725, z, 0, 1, 1, 1);
        this.setInstanceTransform(caps, instance, x, ground + 1.5, z, 0, 1, 1, 1);
        instance += 1;
      }
    }
    posts.instanceMatrix.needsUpdate = true;
    caps.instanceMatrix.needsUpdate = true;
    parent.add(posts, caps);
    this.registerInstances(posts.count);
    this.registerInstances(caps.count);
  }

  private buildRockField(parent: THREE.Group): void {
    const rockGeometries = [0, 1, 2].map((variant) => this.registerGeometry(createRockGeometry(variant)));
    const buckets: WorldObstacle[][] = [[], [], []];
    for (let i = 0; i < this.obstacles.length; i += 1) {
      const obstacle = this.obstacles[i]!;
      if (obstacle.kind !== 'boulder') continue;
      buckets[i % buckets.length]!.push(obstacle);
    }
    for (let variant = 0; variant < buckets.length; variant += 1) {
      const bucket = buckets[variant]!;
      const geometry = rockGeometries[variant]!;
      const rocks = new THREE.InstancedMesh(geometry, variant === 1 ? this.materials.cliffDark : this.materials.cliffLight, bucket.length);
      const outlines = new THREE.InstancedMesh(geometry, this.materials.outline, bucket.length);
      rocks.name = `Near Boulder Variant ${variant + 1}`;
      outlines.name = `Near Boulder Outlines ${variant + 1}`;
      for (let i = 0; i < bucket.length; i += 1) {
        const obstacle = bucket[i]!;
        const yaw = hashUnit(i * 17 + variant * 101 + this.seed) * Math.PI * 2;
        this.setInstanceTransform(
          rocks,
          i,
          obstacle.position.x,
          obstacle.position.y + obstacle.height * 0.44,
          obstacle.position.z,
          yaw,
          obstacle.radius,
          obstacle.height,
          obstacle.radius * 0.84,
        );
        this.setInstanceTransform(
          outlines,
          i,
          obstacle.position.x,
          obstacle.position.y + obstacle.height * 0.44,
          obstacle.position.z,
          yaw,
          obstacle.radius * 1.055,
          obstacle.height * 1.055,
          obstacle.radius * 0.895,
        );
      }
      rocks.instanceMatrix.needsUpdate = true;
      outlines.instanceMatrix.needsUpdate = true;
      rocks.castShadow = true;
      rocks.receiveShadow = true;
      parent.add(outlines, rocks);
      this.registerInstances(rocks.count);
      this.registerInstances(outlines.count);
    }
  }

  private buildVegetation(parent: THREE.Group): void {
    const random = new SeededRandom(this.seed ^ 0x47524545);
    const scrubTransforms: PropTransform[] = [];
    const cactusTransforms: PropTransform[] = [];
    const grassTransforms: PropTransform[] = [];
    let distance = 30;
    while (distance < this.routeLength - 100) {
      const section = this.route.getSectionAtDistance(distance);
      if (section.id !== 'river' && section.id !== 'floodplain' && section.id !== 'quarry') {
        const instancesHere = section.id === 'sand-wash' ? 1 : 2;
        for (let i = 0; i < instancesHere; i += 1) {
          const side = random.next() < 0.5 ? -1 : 1;
          const lateral = side * random.range(section.width * 0.65 + 8, 150);
          this.route.sample(distance + random.signed(10), lateral, this.pointScratch);
          const y = this.sampleHeight(this.pointScratch.x, this.pointScratch.z);
          const scale = random.range(0.65, 1.5);
          const transform = createPropTransform(
            this.pointScratch.x,
            y,
            this.pointScratch.z,
            random.range(0, Math.PI * 2),
            scale,
            scale * random.range(0.65, 1.2),
            scale,
          );
          if (random.next() < 0.24) cactusTransforms.push(transform);
          else scrubTransforms.push(transform);
          if (random.next() < 0.68) {
            grassTransforms.push(createPropTransform(
              transform.x + random.signed(2.4),
              y,
              transform.z + random.signed(2.4),
              random.range(0, Math.PI * 2),
              random.range(0.6, 1.4),
              random.range(0.7, 1.7),
              random.range(0.6, 1.4),
            ));
          }
        }
      }
      distance += random.range(18, 34);
    }

    const scrubGeometry = this.registerGeometry(new THREE.DodecahedronGeometry(0.75, 0));
    const cactusGeometry = this.registerGeometry(new THREE.CylinderGeometry(0.15, 0.24, 2.4, 6));
    const grassGeometry = this.registerGeometry(new THREE.ConeGeometry(0.16, 0.8, 4));
    const scrubs = this.createInstancedProps('Desert Scrub', scrubGeometry, this.materials.scrub, scrubTransforms, 0.55);
    const cacti = this.createInstancedProps('Mesa Cacti', cactusGeometry, this.materials.cactus, cactusTransforms, 1.2);
    const grass = this.createInstancedProps('Dry Grass Tufts', grassGeometry, this.materials.dryGrass, grassTransforms, 0.4);
    parent.add(scrubs, cacti, grass);
    this.foliageMeshes.push(
      { mesh: scrubs, fullCount: scrubs.count },
      { mesh: cacti, fullCount: cacti.count },
      { mesh: grass, fullCount: grass.count },
    );
  }

  private buildCliffLayers(midParent: THREE.Group, farParent: THREE.Group): void {
    const random = new SeededRandom(this.seed ^ 0x434c4946);
    const pillarGeometry = this.registerGeometry(createRockGeometry(7));
    const farGeometry = this.registerGeometry(createRockGeometry(13));
    const midTransforms: PropTransform[] = [];
    const farTransforms: PropTransform[] = [];

    for (let distance = 90; distance < this.routeLength - 80; distance += random.range(95, 145)) {
      const section = this.route.getSectionAtDistance(distance);
      // The quarry route folds back tightly on itself. Generic canyon pillars
      // placed relative to one arm can intrude into the neighboring arm and
      // read as floating slabs; the quarry has its own purpose-built scenery.
      if (section.id === 'quarry') continue;
      const density = section.id === 'floodplain' || section.id === 'outpost' ? 1 : 2;
      for (let i = 0; i < density; i += 1) {
        const side = i === 0 ? -1 : 1;
        const lateral = side * random.range(76, 178);
        this.route.sample(distance + random.signed(35), lateral, this.pointScratch);
        const width = random.range(8, 22);
        const nearestTrack = this.route.project(this.pointScratch.x, this.pointScratch.z);
        if (Math.abs(nearestTrack.lateralOffset) < width * 1.4 + 34) continue;
        const ground = this.sampleHeight(this.pointScratch.x, this.pointScratch.z);
        midTransforms.push(createPropTransform(
          this.pointScratch.x,
          ground + width * random.range(1.2, 2.1),
          this.pointScratch.z,
          random.range(0, Math.PI * 2),
          width,
          width * random.range(2.7, 5.4),
          width * random.range(0.75, 1.3),
        ));
      }
    }

    for (let distance = 120; distance < this.routeLength; distance += random.range(260, 390)) {
      const side = random.next() < 0.5 ? -1 : 1;
      const lateral = side * random.range(270, this.terrainHalfWidth - 18);
      this.route.sample(distance, lateral, this.pointScratch);
      const width = random.range(28, 54);
      const nearestTrack = this.route.project(this.pointScratch.x, this.pointScratch.z);
      if (Math.abs(nearestTrack.lateralOffset) < width * 2.7 + 55) continue;
      const ground = this.sampleHeight(this.pointScratch.x, this.pointScratch.z);
      farTransforms.push(createPropTransform(
        this.pointScratch.x,
        ground + width * 1.35,
        this.pointScratch.z,
        random.range(0, Math.PI * 2),
        width * random.range(1.4, 2.5),
        width * random.range(2.5, 4.2),
        width,
      ));
    }

    const pillars = this.createInstancedProps(
      'Layered Canyon Pillars',
      pillarGeometry,
      this.materials.cliffDark,
      midTransforms,
      0,
    );
    const mesas = this.createInstancedProps(
      'Distant Painted Mesas',
      farGeometry,
      this.materials.distantMesa,
      farTransforms,
      0,
    );
    pillars.castShadow = true;
    midParent.add(pillars);
    farParent.add(mesas);
    this.optionalMidScenery.push(pillars);
    this.optionalFarScenery.push(mesas);
  }

  private buildQuarry(parent: THREE.Group): void {
    const quarry = this.route.getSection('quarry');
    const unitBox = this.registerGeometry(new THREE.BoxGeometry(1, 1, 1));
    const barrierObstacles = this.obstacles.filter((obstacle) => obstacle.kind === 'quarry-barrier');
    const barriers = new THREE.InstancedMesh(unitBox, this.materials.concrete, barrierObstacles.length);
    barriers.name = 'Quarry Concrete Barriers';
    for (let i = 0; i < barrierObstacles.length; i += 1) {
      const obstacle = barrierObstacles[i]!;
      const track = this.sampleTrackData(obstacle.position.x, obstacle.position.z, quarry.startDistance);
      const yaw = Math.atan2(track.tangent.x, track.tangent.z);
      this.setInstanceTransform(
        barriers,
        i,
        obstacle.position.x,
        obstacle.position.y + 0.48,
        obstacle.position.z,
        yaw,
        3.2,
        0.95,
        0.72,
      );
    }
    barriers.instanceMatrix.needsUpdate = true;
    barriers.castShadow = true;
    parent.add(barriers);
    this.registerInstances(barriers.count);

    const frameCount = 4;
    const framePosts = new THREE.InstancedMesh(unitBox, this.materials.steel, frameCount * 2);
    const frameTops = new THREE.InstancedMesh(unitBox, this.materials.steel, frameCount);
    framePosts.name = 'Quarry Gantry Uprights';
    frameTops.name = 'Quarry Gantry Beams';
    let postIndex = 0;
    for (let i = 0; i < frameCount; i += 1) {
      const distance = quarry.startDistance + quarry.length * (0.12 + i * 0.2);
      this.route.sample(distance, 0, this.pointScratch);
      this.route.sampleRight(distance, this.rightScratch);
      this.route.sampleTangent(distance, this.tangentScratch);
      const yaw = Math.atan2(this.tangentScratch.x, this.tangentScratch.z);
      const halfWidth = quarry.width * 0.5 + 3.5;
      for (const side of [-1, 1]) {
        const x = this.pointScratch.x + this.rightScratch.x * halfWidth * side;
        const z = this.pointScratch.z + this.rightScratch.z * halfWidth * side;
        const ground = this.sampleHeight(x, z);
        this.setInstanceTransform(framePosts, postIndex, x, ground + 4.2, z, yaw, 0.42, 8.4, 0.42);
        postIndex += 1;
      }
      this.setInstanceTransform(
        frameTops,
        i,
        this.pointScratch.x,
        this.pointScratch.y + 7.8,
        this.pointScratch.z,
        yaw,
        halfWidth * 2 + 0.5,
        0.46,
        0.48,
      );
    }
    framePosts.instanceMatrix.needsUpdate = true;
    frameTops.instanceMatrix.needsUpdate = true;
    parent.add(framePosts, frameTops);
    this.registerInstances(framePosts.count);
    this.registerInstances(frameTops.count);

    const warningGeometry = this.registerGeometry(new THREE.ConeGeometry(1, 1, 3));
    const warnings = new THREE.InstancedMesh(warningGeometry, this.materials.warning, 8);
    warnings.name = 'Quarry Warning Diamonds';
    for (let i = 0; i < warnings.count; i += 1) {
      const distance = quarry.startDistance + quarry.length * ((i + 0.5) / warnings.count);
      const lateral = (i % 2 === 0 ? -1 : 1) * (quarry.width * 0.5 + 2.2);
      this.route.sample(distance, lateral, this.pointScratch);
      this.route.sampleTangent(distance, this.tangentScratch);
      const yaw = Math.atan2(this.tangentScratch.x, this.tangentScratch.z) + Math.PI * 0.5;
      this.pointScratch.y = this.sampleHeight(this.pointScratch.x, this.pointScratch.z) + 2.2;
      this.setInstanceTransform(warnings, i, this.pointScratch.x, this.pointScratch.y, this.pointScratch.z, yaw, 0.82, 0.82, 0.18);
    }
    warnings.instanceMatrix.needsUpdate = true;
    parent.add(warnings);
    this.registerInstances(warnings.count);
  }

  private buildOutpost(parent: THREE.Group): void {
    const outpost = this.route.getSection('outpost');
    const unitBox = this.registerGeometry(new THREE.BoxGeometry(1, 1, 1));
    const random = new SeededRandom(this.seed ^ 0x4f555450);
    const buildings: PropTransform[] = [];
    const windows: PropTransform[] = [];
    for (let i = 0; i < 10; i += 1) {
      const distance = outpost.startDistance + outpost.length * (0.12 + (i % 5) * 0.16);
      const side = i < 5 ? -1 : 1;
      const lateral = side * random.range(24, 54);
      this.route.sample(distance, lateral, this.pointScratch);
      this.route.sampleTangent(distance, this.tangentScratch);
      const yaw = Math.atan2(this.tangentScratch.x, this.tangentScratch.z) + random.signed(0.18);
      const width = random.range(7, 13);
      const height = random.range(4.5, 8.5);
      const depth = random.range(6, 11);
      const ground = this.sampleHeight(this.pointScratch.x, this.pointScratch.z);
      buildings.push(createPropTransform(
        this.pointScratch.x,
        ground + height * 0.5,
        this.pointScratch.z,
        yaw,
        width,
        height,
        depth,
      ));
      this.rightScratch.set(Math.cos(yaw), 0, -Math.sin(yaw));
      windows.push(createPropTransform(
        this.pointScratch.x - Math.sin(yaw) * (depth * 0.5 + 0.03),
        ground + height * 0.6,
        this.pointScratch.z - Math.cos(yaw) * (depth * 0.5 + 0.03),
        yaw,
        width * 0.58,
        height * 0.2,
        0.08,
      ));
    }
    const buildingMeshes = this.createInstancedProps(
      'Finish Outpost Buildings', unitBox, this.materials.canvas, buildings, 0,
    );
    const windowMeshes = this.createInstancedProps(
      'Finish Outpost Window Strips', unitBox, this.materials.darkWindow, windows, 0,
    );
    buildingMeshes.castShadow = true;
    parent.add(buildingMeshes, windowMeshes);

    const finishDistance = this.routeLength - 72;
    this.route.sample(finishDistance, 45, this.pointScratch);
    const towerGround = this.sampleHeight(this.pointScratch.x, this.pointScratch.z);
    const tankGeometry = this.registerGeometry(new THREE.CylinderGeometry(2.5, 2.8, 4.2, 10));
    const tank = new THREE.Mesh(tankGeometry, this.materials.steel);
    tank.name = 'Outpost Water Tower Tank';
    tank.position.set(this.pointScratch.x, towerGround + 13.5, this.pointScratch.z);
    tank.castShadow = true;
    parent.add(tank);

    const legs = new THREE.InstancedMesh(unitBox, this.materials.timber, 4);
    legs.name = 'Outpost Water Tower Legs';
    for (let i = 0; i < 4; i += 1) {
      const angle = Math.PI * 0.25 + i * Math.PI * 0.5;
      const x = this.pointScratch.x + Math.cos(angle) * 1.9;
      const z = this.pointScratch.z + Math.sin(angle) * 1.9;
      this.setInstanceTransform(legs, i, x, towerGround + 6, z, -angle * 0.07, 0.28, 12, 0.28);
    }
    legs.instanceMatrix.needsUpdate = true;
    parent.add(legs);
    this.registerInstances(legs.count);

    const flagGeometry = this.registerGeometry(new THREE.PlaneGeometry(3.4, 1.4, 1, 1));
    const flags = new THREE.InstancedMesh(flagGeometry, this.materials.checkpoint, 14);
    flags.name = 'Outpost Finish Flags';
    for (let i = 0; i < flags.count; i += 1) {
      const distance = outpost.startDistance + outpost.length * ((i + 0.5) / flags.count);
      const side = i % 2 === 0 ? -1 : 1;
      this.route.sample(distance, side * 20, this.pointScratch);
      this.route.sampleTangent(distance, this.tangentScratch);
      const yaw = Math.atan2(this.tangentScratch.x, this.tangentScratch.z) + side * Math.PI * 0.5;
      this.pointScratch.y = this.sampleHeight(this.pointScratch.x, this.pointScratch.z) + 4.4;
      this.setInstanceTransform(flags, i, this.pointScratch.x, this.pointScratch.y, this.pointScratch.z, yaw, 1, 1, 1);
    }
    flags.instanceMatrix.needsUpdate = true;
    parent.add(flags);
    this.registerInstances(flags.count);
  }

  private createInstancedProps(
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    transforms: readonly PropTransform[],
    baseHeightOffset: number,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, transforms.length);
    mesh.name = name;
    for (let i = 0; i < transforms.length; i += 1) {
      const transform = transforms[i]!;
      this.setInstanceTransform(
        mesh,
        i,
        transform.x,
        transform.y + baseHeightOffset * transform.sy,
        transform.z,
        transform.yaw,
        transform.sx,
        transform.sy,
        transform.sz,
      );
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    this.registerInstances(mesh.count);
    return mesh;
  }

  private setInstanceTransform(
    mesh: THREE.InstancedMesh,
    index: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    scaleX: number,
    scaleY: number,
    scaleZ: number,
  ): void {
    this.pointScratchB.set(x, y, z);
    this.quaternionScratch.setFromAxisAngle(UP, yaw);
    this.scaleScratch.set(scaleX, scaleY, scaleZ);
    this.matrixScratch.compose(this.pointScratchB, this.quaternionScratch, this.scaleScratch);
    mesh.setMatrixAt(index, this.matrixScratch);
  }

  private overwriteGridBoundaryNormals(
    geometry: THREE.BufferGeometry,
    positions: Float32Array,
    longitudinalSegments: number,
    lateralSegments: number,
  ): void {
    const normals = geometry.getAttribute('normal');
    const rowSize = lateralSegments + 1;
    for (const longitudinal of [0, longitudinalSegments]) {
      for (let lateral = 0; lateral <= lateralSegments; lateral += 1) {
        const vertex = longitudinal * rowSize + lateral;
        const offset = vertex * 3;
        this.sampleNormal(positions[offset]!, positions[offset + 2]!, this.normalScratch);
        normals.setXYZ(vertex, this.normalScratch.x, this.normalScratch.y, this.normalScratch.z);
      }
    }
    normals.needsUpdate = true;
  }

  private registerGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    this.ownedGeometries.add(geometry);
    return geometry;
  }

  private registerInstances(count: number): void {
    this.instancedMeshCount += 1;
    this.instanceCount += count;
  }
}

function createTerrainSample(): MutableTerrainSample {
  return {
    height: 0,
    normal: new THREE.Vector3(0, 1, 0),
    slope: 0,
    surface: SURFACE_DEFINITIONS.gravel,
    track: createTrackSample(),
    nearbyObstacleDistance: Number.POSITIVE_INFINITY,
  };
}

function createTrackSample(): TrackSample {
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

function getSurfaceDefinition(type: SurfaceType, waterDepth: number): SurfaceDefinition {
  if (type !== 'water') return SURFACE_DEFINITIONS[type];
  const index = THREE.MathUtils.clamp(Math.round(waterDepth / 0.05), 0, WATER_SURFACE_BINS.length - 1);
  return WATER_SURFACE_BINS[index]!;
}

function fillGridIndices(target: Uint32Array, longitudinalSegments: number, lateralSegments: number): void {
  const rowSize = lateralSegments + 1;
  let offset = 0;
  for (let longitudinal = 0; longitudinal < longitudinalSegments; longitudinal += 1) {
    for (let lateral = 0; lateral < lateralSegments; lateral += 1) {
      const a = longitudinal * rowSize + lateral;
      const b = a + rowSize;
      target[offset] = a;
      target[offset + 1] = b;
      target[offset + 2] = a + 1;
      target[offset + 3] = a + 1;
      target[offset + 4] = b;
      target[offset + 5] = b + 1;
      offset += 6;
    }
  }
}

function createRockGeometry(variant: number): THREE.BufferGeometry {
  const radialSegments = 7;
  const levels = 4;
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let level = 0; level < levels; level += 1) {
    const y = level / (levels - 1) - 0.5;
    const taper = level === 0 ? 0.58 : level === levels - 1 ? 0.36 : 1;
    for (let radial = 0; radial < radialSegments; radial += 1) {
      const angle = radial / radialSegments * Math.PI * 2;
      const jitter = 0.78 + hashUnit(variant * 97 + level * 31 + radial * 13) * 0.38;
      vertices.push(Math.cos(angle) * taper * jitter, y, Math.sin(angle) * taper * jitter);
    }
  }
  for (let level = 0; level < levels - 1; level += 1) {
    for (let radial = 0; radial < radialSegments; radial += 1) {
      const nextRadial = (radial + 1) % radialSegments;
      const a = level * radialSegments + radial;
      const b = level * radialSegments + nextRadial;
      const c = (level + 1) * radialSegments + radial;
      const d = (level + 1) * radialSegments + nextRadial;
      indices.push(a, c, b, b, c, d);
    }
  }
  for (let radial = 1; radial < radialSegments - 1; radial += 1) {
    indices.push(radialSegments - 1, radial, radial - 1);
    const top = (levels - 1) * radialSegments;
    indices.push(top, top + radial - 1, top + radial);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function createPropTransform(
  x: number,
  y: number,
  z: number,
  yaw: number,
  sx: number,
  sy: number,
  sz: number,
): PropTransform {
  return { x, y, z, yaw, sx, sy, sz };
}

function obstacleCellKey(x: number, z: number): number {
  return (x + 32768) * 65536 + z + 32768;
}

function hashUnit(value: number): number {
  let hash = value | 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x21f0aaad);
  hash = Math.imul(hash ^ (hash >>> 15), 0x735a2d97);
  return ((hash ^ (hash >>> 15)) >>> 0) / 4294967296;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = THREE.MathUtils.clamp((value - edge0) / Math.max(0.000001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function smoothPulse(value: number, riseStart: number, riseEnd: number, fallStart: number, fallEnd: number): number {
  return smoothstep(riseStart, riseEnd, value) * (1 - smoothstep(fallStart, fallEnd, value));
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

const SHARED_EULER = new THREE.Euler();
