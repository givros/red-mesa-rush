import * as THREE from 'three';
import type { QualitySettings, SurfaceType, VehicleState } from '../types/contracts';

const MAX_PARTICLES = 420;
const MAX_TRACKS = 420;
const SURFACE_COLORS: Record<SurfaceType, THREE.Color> = {
  gravel: new THREE.Color('#efe0c2'),
  sand: new THREE.Color('#f5c66e'),
  mud: new THREE.Color('#4b2c27'),
  rock: new THREE.Color('#d7a17b'),
  water: new THREE.Color('#b9f5ef'),
};

const PARTICLE_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    // Clamp near-camera sheets: water droplets may pass the chase camera, but
    // must remain graphic accents rather than screen-filling quads.
    gl_PointSize = min(20.0, aSize * (55.0 / max(4.5, -mv.z)));
    vAlpha = aAlpha;
    vColor = aColor;
  }
`;

const PARTICLE_FRAGMENT = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float d = dot(p, p);
    if (d > 1.0) discard;
    float ink = step(0.72, d);
    vec3 color = mix(vColor, vec3(0.08, 0.16, 0.17), ink * 0.55);
    float alpha = vAlpha * (1.0 - smoothstep(0.82, 1.0, d));
    gl_FragColor = vec4(color, alpha);
  }
`;

export class VehicleEffects {
  readonly group = new THREE.Group();
  private readonly positions = new Float32Array(MAX_PARTICLES * 3);
  private readonly velocities = new Float32Array(MAX_PARTICLES * 3);
  private readonly colors = new Float32Array(MAX_PARTICLES * 3);
  private readonly life = new Float32Array(MAX_PARTICLES);
  private readonly maxLife = new Float32Array(MAX_PARTICLES);
  private readonly sizes = new Float32Array(MAX_PARTICLES);
  private readonly alphas = new Float32Array(MAX_PARTICLES);
  private readonly particleGeometry = new THREE.BufferGeometry();
  private readonly particleMaterial: THREE.ShaderMaterial;
  private readonly points: THREE.Points;
  private readonly trackMesh: THREE.InstancedMesh;
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly trackPosition = new THREE.Vector3();
  private readonly euler = new THREE.Euler(-Math.PI / 2, 0, 0);
  private particleCursor = 0;
  private trackCursor = 0;
  private emissionClock = 0;
  private qualityDensity = 1;
  private seed = 0x4d455341;

  constructor() {
    const sizeAttribute = new THREE.BufferAttribute(this.sizes, 1);
    const alphaAttribute = new THREE.BufferAttribute(this.alphas, 1);
    const colorAttribute = new THREE.BufferAttribute(this.colors, 3);
    this.particleGeometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.particleGeometry.setAttribute('aSize', sizeAttribute);
    this.particleGeometry.setAttribute('aAlpha', alphaAttribute);
    this.particleGeometry.setAttribute('aColor', colorAttribute);
    this.particleGeometry.setDrawRange(0, MAX_PARTICLES);
    this.particleMaterial = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.points = new THREE.Points(this.particleGeometry, this.particleMaterial);
    this.points.frustumCulled = false;
    this.group.add(this.points);

    const trackGeometry = new THREE.PlaneGeometry(0.34, 1.1);
    const trackMaterial = new THREE.MeshBasicMaterial({
      color: '#452e28',
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.trackMesh = new THREE.InstancedMesh(trackGeometry, trackMaterial, MAX_TRACKS);
    this.trackMesh.frustumCulled = true;
    this.trackMesh.count = 0;
    this.group.add(this.trackMesh);
  }

  applyQuality(settings: QualitySettings): void {
    this.qualityDensity = settings.particleDensity;
  }

  update(dt: number, vehicles: readonly VehicleState[]): void {
    this.emissionClock += dt;
    const positionsAttribute = this.particleGeometry.getAttribute('position') as THREE.BufferAttribute;
    for (let index = 0; index < MAX_PARTICLES; index += 1) {
      const remaining = this.life[index] ?? 0;
      if (remaining <= 0) {
        this.alphas[index] = 0;
        continue;
      }
      const offset = index * 3;
      const nextLife = Math.max(0, remaining - dt);
      this.life[index] = nextLife;
      this.velocities[offset + 1] = (this.velocities[offset + 1] ?? 0) + dt * 0.52;
      this.positions[offset] = (this.positions[offset] ?? 0) + (this.velocities[offset] ?? 0) * dt;
      this.positions[offset + 1] = (this.positions[offset + 1] ?? 0) + (this.velocities[offset + 1] ?? 0) * dt;
      this.positions[offset + 2] = (this.positions[offset + 2] ?? 0) + (this.velocities[offset + 2] ?? 0) * dt;
      const normalized = nextLife / Math.max(0.001, this.maxLife[index] ?? 1);
      this.alphas[index] = Math.min(1, normalized * 2.5) * Math.min(1, (1 - normalized) * 8);
      this.sizes[index] = (this.sizes[index] ?? 1) + dt * 3.5;
    }

    if (this.emissionClock >= 1 / 20) {
      this.emissionClock = 0;
      for (const vehicle of vehicles) this.emitWheelInteraction(vehicle);
    }

    positionsAttribute.needsUpdate = true;
    (this.particleGeometry.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.particleGeometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    (this.particleGeometry.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
  }

  impact(position: THREE.Vector3, force: number, surface: SurfaceType): void {
    const count = Math.min(24, Math.max(5, Math.round(force * 0.8 * this.qualityDensity)));
    for (let index = 0; index < count; index += 1) {
      this.spawn(position.x, position.y + 0.25, position.z, surface, 0.45 + this.random() * 0.45, 9 + force * 0.3, 4.5);
    }
  }

  splash(position: THREE.Vector3, intensity: number): void {
    const count = Math.min(30, Math.max(8, Math.round(intensity * 10 * this.qualityDensity)));
    for (let index = 0; index < count; index += 1) {
      this.spawn(position.x, position.y + 0.15, position.z, 'water', 0.38 + this.random() * 0.42, 12 + intensity * 4, 7.5);
    }
  }

  reset(): void {
    this.life.fill(0);
    this.alphas.fill(0);
    this.trackCursor = 0;
    this.trackMesh.count = 0;
  }

  dispose(): void {
    this.particleGeometry.dispose();
    this.particleMaterial.dispose();
    this.trackMesh.geometry.dispose();
    (this.trackMesh.material as THREE.Material).dispose();
  }

  private emitWheelInteraction(vehicle: VehicleState): void {
    if (vehicle.speedKph < 7) return;
    const slip = vehicle.wheelStates.reduce(
      (sum, wheel) => sum + Math.abs(wheel.longitudinalSlip) + Math.abs(wheel.lateralSlip),
      0,
    ) * 0.25;
    const count = Math.min(2, Math.max(1, Math.round((0.6 + slip * 0.8) * this.qualityDensity)));
    for (let wheelIndex = 0; wheelIndex < vehicle.wheelStates.length; wheelIndex += 1) {
      const wheel = vehicle.wheelStates[wheelIndex]!;
      if (!wheel.grounded) continue;
      if (wheelIndex < 2 && wheel.surface !== 'water') continue;
      for (let index = 0; index < count; index += 1) {
        this.spawn(
          wheel.contactPoint.x,
          wheel.contactPoint.y + 0.12,
          wheel.contactPoint.z,
          wheel.surface,
          wheel.surface === 'water' ? 0.32 : 0.46 + this.random() * 0.34,
          3 + slip * 5,
          wheel.surface === 'water' ? 5.5 : 2.4,
        );
      }
      if (wheelIndex >= 2 && (vehicle.currentSurface === 'mud' || vehicle.currentSurface === 'sand' || vehicle.currentSurface === 'gravel')) {
        this.addTrack(wheel.contactPoint, vehicle.yaw, vehicle.currentSurface);
      }
    }
  }

  private spawn(
    x: number,
    y: number,
    z: number,
    surface: SurfaceType,
    lifetime: number,
    speed: number,
    verticalBias: number,
  ): void {
    const index = this.particleCursor;
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
    const offset = index * 3;
    const angle = this.random() * Math.PI * 2;
    const radial = speed * (0.25 + this.random() * 0.75);
    this.positions[offset] = x;
    this.positions[offset + 1] = y;
    this.positions[offset + 2] = z;
    this.velocities[offset] = Math.cos(angle) * radial;
    this.velocities[offset + 1] = verticalBias * (0.45 + this.random() * 0.65);
    this.velocities[offset + 2] = Math.sin(angle) * radial;
    const color = SURFACE_COLORS[surface];
    const variation = 0.78 + this.random() * 0.32;
    this.colors[offset] = color.r * variation;
    this.colors[offset + 1] = color.g * variation;
    this.colors[offset + 2] = color.b * variation;
    this.life[index] = lifetime;
    this.maxLife[index] = lifetime;
    this.sizes[index] = surface === 'mud' ? 3.5 + this.random() * 4 : 5 + this.random() * 5;
    this.alphas[index] = 1;
  }

  private addTrack(position: THREE.Vector3, yaw: number, surface: SurfaceType): void {
    const index = this.trackCursor;
    this.trackCursor = (this.trackCursor + 1) % MAX_TRACKS;
    this.trackPosition.copy(position);
    this.trackPosition.y += 0.025;
    this.euler.set(-Math.PI / 2, yaw, 0);
    this.quaternion.setFromEuler(this.euler);
    const width = surface === 'mud' ? 1.15 : surface === 'sand' ? 0.95 : 0.74;
    this.scale.set(width, 1, 1);
    this.matrix.compose(this.trackPosition, this.quaternion, this.scale);
    this.trackMesh.setMatrixAt(index, this.matrix);
    this.trackMesh.count = Math.min(MAX_TRACKS, Math.max(this.trackMesh.count, index + 1));
    this.trackMesh.instanceMatrix.needsUpdate = true;
  }

  private random(): number {
    let value = (this.seed += 0x6d2b79f5);
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }
}
