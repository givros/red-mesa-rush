import * as THREE from 'three';
import type { SurfaceType } from '../types/contracts';

export interface WorldMaterialPalette {
  readonly terrain: THREE.MeshToonMaterial;
  readonly gravel: THREE.MeshToonMaterial;
  readonly sand: THREE.MeshToonMaterial;
  readonly mud: THREE.MeshToonMaterial;
  readonly rock: THREE.MeshToonMaterial;
  readonly water: THREE.MeshToonMaterial;
  readonly cliffLight: THREE.MeshToonMaterial;
  readonly cliffDark: THREE.MeshToonMaterial;
  readonly outline: THREE.MeshBasicMaterial;
  readonly scrub: THREE.MeshToonMaterial;
  readonly cactus: THREE.MeshToonMaterial;
  readonly dryGrass: THREE.MeshToonMaterial;
  readonly concrete: THREE.MeshToonMaterial;
  readonly steel: THREE.MeshToonMaterial;
  readonly timber: THREE.MeshToonMaterial;
  readonly checkpoint: THREE.MeshToonMaterial;
  readonly warning: THREE.MeshToonMaterial;
  readonly canvas: THREE.MeshToonMaterial;
  readonly darkWindow: THREE.MeshToonMaterial;
  readonly distantMesa: THREE.MeshBasicMaterial;
}

/** Shared cel-shaded material roles for the whole procedural world. */
export class WorldMaterials implements WorldMaterialPalette {
  readonly terrain: THREE.MeshToonMaterial;
  readonly gravel: THREE.MeshToonMaterial;
  readonly sand: THREE.MeshToonMaterial;
  readonly mud: THREE.MeshToonMaterial;
  readonly rock: THREE.MeshToonMaterial;
  readonly water: THREE.MeshToonMaterial;
  readonly cliffLight: THREE.MeshToonMaterial;
  readonly cliffDark: THREE.MeshToonMaterial;
  readonly outline: THREE.MeshBasicMaterial;
  readonly scrub: THREE.MeshToonMaterial;
  readonly cactus: THREE.MeshToonMaterial;
  readonly dryGrass: THREE.MeshToonMaterial;
  readonly concrete: THREE.MeshToonMaterial;
  readonly steel: THREE.MeshToonMaterial;
  readonly timber: THREE.MeshToonMaterial;
  readonly checkpoint: THREE.MeshToonMaterial;
  readonly warning: THREE.MeshToonMaterial;
  readonly canvas: THREE.MeshToonMaterial;
  readonly darkWindow: THREE.MeshToonMaterial;
  readonly distantMesa: THREE.MeshBasicMaterial;

  private readonly ramp: THREE.DataTexture;
  private readonly ownedMaterials: THREE.Material[];

  constructor() {
    this.ramp = createToonRamp();
    this.terrain = this.toon('#f2a05d', { vertexColors: true });
    this.gravel = this.toon('#7e5143');
    this.sand = this.toon('#c88949');
    this.mud = this.toon('#403b34');
    this.rock = this.toon('#633c43');
    this.water = this.toon('#2a9fa5', {
      color: '#2a9fa5',
      emissive: new THREE.Color('#082d37'),
      emissiveIntensity: 0.32,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.cliffLight = this.toon('#c55836');
    this.cliffDark = this.toon('#71313a');
    this.outline = new THREE.MeshBasicMaterial({
      color: '#183a42',
      side: THREE.BackSide,
      depthWrite: true,
    });
    this.scrub = this.toon('#6c813b');
    this.cactus = this.toon('#39715f');
    this.dryGrass = this.toon('#c4a14b', { side: THREE.DoubleSide });
    this.concrete = this.toon('#b8a47e');
    this.steel = this.toon('#294e55');
    this.timber = this.toon('#70402c');
    this.checkpoint = this.toon('#c8f24b', {
      emissive: new THREE.Color('#6b8b17'),
      emissiveIntensity: 0.62,
    });
    this.warning = this.toon('#f5c342', {
      emissive: new THREE.Color('#7c3d0d'),
      emissiveIntensity: 0.18,
    });
    this.canvas = this.toon('#f1e1bb', { side: THREE.DoubleSide });
    this.darkWindow = this.toon('#183b46', {
      emissive: new THREE.Color('#09222b'),
      emissiveIntensity: 0.24,
    });
    this.distantMesa = new THREE.MeshBasicMaterial({ color: '#713f4b', fog: true });

    this.ownedMaterials = [
      this.terrain,
      this.gravel,
      this.sand,
      this.mud,
      this.rock,
      this.water,
      this.cliffLight,
      this.cliffDark,
      this.outline,
      this.scrub,
      this.cactus,
      this.dryGrass,
      this.concrete,
      this.steel,
      this.timber,
      this.checkpoint,
      this.warning,
      this.canvas,
      this.darkWindow,
      this.distantMesa,
    ];
  }

  forSurface(surface: SurfaceType): THREE.MeshToonMaterial {
    switch (surface) {
      case 'gravel': return this.gravel;
      case 'sand': return this.sand;
      case 'mud': return this.mud;
      case 'rock': return this.rock;
      case 'water': return this.water;
    }
  }

  dispose(): void {
    for (const material of this.ownedMaterials) material.dispose();
    this.ramp.dispose();
  }

  private toon(
    color: THREE.ColorRepresentation,
    overrides: THREE.MeshToonMaterialParameters = {},
  ): THREE.MeshToonMaterial {
    return new THREE.MeshToonMaterial({
      color,
      gradientMap: this.ramp,
      ...overrides,
    });
  }
}

function createToonRamp(): THREE.DataTexture {
  const data = new Uint8Array([34, 96, 174, 255]);
  const texture = new THREE.DataTexture(data, data.length, 1, THREE.RedFormat, THREE.UnsignedByteType);
  texture.name = 'red-mesa-four-band-toon-ramp';
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}
