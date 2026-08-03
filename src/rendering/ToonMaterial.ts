import * as THREE from 'three';

export type ToonSurfaceRole =
  | 'terrain'
  | 'rock'
  | 'sand'
  | 'mud'
  | 'water'
  | 'rubber'
  | 'glass'
  | 'vehiclePaint'
  | 'vegetation'
  | 'metal'
  | 'trim'
  | 'decal'
  | 'signal';

export interface ToonPalette {
  readonly bands: readonly [string, string, string] | readonly [string, string, string, string];
  readonly thresholds: readonly [number, number] | readonly [number, number, number];
  readonly highlight: string;
  readonly highlightThreshold: number;
  readonly atmosphereInfluence: number;
  readonly hatchOpacity: number;
}

export interface ToonSurfaceOptions {
  palette?: Partial<ToonPalette>;
  map?: THREE.Texture | null;
  opacity?: number;
  side?: THREE.Side;
  depthWrite?: boolean;
  hatch?: boolean;
  transparent?: boolean;
  emissive?: string;
  emissiveStrength?: number;
  polygonOffset?: boolean;
  polygonOffsetFactor?: number;
  polygonOffsetUnits?: number;
}

export interface ToonAtmosphereSettings {
  color: THREE.ColorRepresentation;
  near: number;
  far: number;
  steps: number;
}

const SURFACE_PALETTES: Record<ToonSurfaceRole, ToonPalette> = {
  terrain: {
    bands: ['#174f54', '#9b5134', '#ce7548', '#f1b46b'],
    thresholds: [0.24, 0.52, 0.78], highlight: '#ffd99a', highlightThreshold: 0.92,
    atmosphereInfluence: 0.82, hatchOpacity: 0.09,
  },
  rock: {
    bands: ['#123f46', '#763d33', '#b85b3f', '#e18a57'],
    thresholds: [0.27, 0.55, 0.8], highlight: '#ffc17d', highlightThreshold: 0.9,
    atmosphereInfluence: 0.74, hatchOpacity: 0.13,
  },
  sand: {
    bands: ['#315d5c', '#b87542', '#e2a75e', '#f7d58d'],
    thresholds: [0.22, 0.5, 0.76], highlight: '#fff0bd', highlightThreshold: 0.9,
    atmosphereInfluence: 0.78, hatchOpacity: 0.06,
  },
  mud: {
    bands: ['#0d3a40', '#493d34', '#75513c', '#ad7650'],
    thresholds: [0.3, 0.58, 0.82], highlight: '#d7a174', highlightThreshold: 0.76,
    atmosphereInfluence: 0.68, hatchOpacity: 0.14,
  },
  water: {
    bands: ['#073f4a', '#19747d', '#44aeb2', '#a4eef0'],
    thresholds: [0.3, 0.56, 0.78], highlight: '#f4ffff', highlightThreshold: 0.63,
    atmosphereInfluence: 0.55, hatchOpacity: 0.02,
  },
  rubber: {
    bands: ['#062f35', '#17383b', '#2c4a4b'],
    thresholds: [0.38, 0.72], highlight: '#63807c', highlightThreshold: 0.93,
    atmosphereInfluence: 0.35, hatchOpacity: 0.08,
  },
  glass: {
    bands: ['#082f3c', '#176273', '#4db2bb', '#b9f5ef'],
    thresholds: [0.25, 0.52, 0.73], highlight: '#ffffff', highlightThreshold: 0.58,
    atmosphereInfluence: 0.35, hatchOpacity: 0.025,
  },
  vehiclePaint: {
    bands: ['#073c43', '#7e292d', '#dc4737', '#ff8a53'],
    thresholds: [0.2, 0.5, 0.76], highlight: '#ffe0a6', highlightThreshold: 0.7,
    atmosphereInfluence: 0.36, hatchOpacity: 0.07,
  },
  vegetation: {
    bands: ['#153f40', '#46613c', '#75834a'],
    thresholds: [0.32, 0.7], highlight: '#b4bc69', highlightThreshold: 0.9,
    atmosphereInfluence: 0.65, hatchOpacity: 0.08,
  },
  metal: {
    bands: ['#07383f', '#40545a', '#77898c', '#b9c3bc'],
    thresholds: [0.28, 0.58, 0.82], highlight: '#f5f2d9', highlightThreshold: 0.72,
    atmosphereInfluence: 0.42, hatchOpacity: 0.08,
  },
  trim: {
    bands: ['#052f35', '#17444a', '#2e6061'],
    thresholds: [0.36, 0.72], highlight: '#8fb1aa', highlightThreshold: 0.86,
    atmosphereInfluence: 0.3, hatchOpacity: 0.08,
  },
  decal: {
    bands: ['#082f34', '#17474b', '#f0dfb0'],
    thresholds: [0.34, 0.72], highlight: '#fff7dc', highlightThreshold: 0.9,
    atmosphereInfluence: 0.25, hatchOpacity: 0,
  },
  signal: {
    bands: ['#345c51', '#b9d73b', '#ebff55'],
    thresholds: [0.2, 0.58], highlight: '#ffffff', highlightThreshold: 0.55,
    atmosphereInfluence: 0.12, hatchOpacity: 0,
  },
};

const WHITE_PIXEL = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
WHITE_PIXEL.colorSpace = THREE.SRGBColorSpace;
WHITE_PIXEL.magFilter = THREE.NearestFilter;
WHITE_PIXEL.minFilter = THREE.NearestFilter;
WHITE_PIXEL.needsUpdate = true;

const vertexShader = /* glsl */ `
  #include <common>
  #include <shadowmap_pars_vertex>

  varying vec3 vWorldPosition;
  varying vec3 vViewPosition;
  varying vec3 vViewNormal;
  varying vec2 vUv;

  void main() {
    vec3 transformed = position;
    vec3 objectNormal = normal;

    #ifdef USE_INSTANCING
      transformed = (instanceMatrix * vec4(transformed, 1.0)).xyz;
      objectNormal = normalize(mat3(instanceMatrix) * objectNormal);
    #endif

    vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
    vec4 viewPosition = viewMatrix * worldPosition;
    vec3 transformedNormal = normalize(normalMatrix * objectNormal);
    vWorldPosition = worldPosition.xyz;
    vViewPosition = viewPosition.xyz;
    vViewNormal = transformedNormal;
    vUv = uv;
    gl_Position = projectionMatrix * viewPosition;
    #include <shadowmap_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  #include <common>
  #include <packing>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>

  uniform sampler2D uRamp;
  uniform sampler2D uMap;
  uniform float uBandCount;
  uniform vec3 uThresholds;
  uniform vec3 uSunDirection;
  uniform vec3 uHighlightColor;
  uniform float uHighlightThreshold;
  uniform float uHatchOpacity;
  uniform float uHatchEnabled;
  uniform vec3 uAtmosphereColor;
  uniform float uAtmosphereNear;
  uniform float uAtmosphereFar;
  uniform float uAtmosphereSteps;
  uniform float uAtmosphereInfluence;
  uniform vec3 uEmissive;
  uniform float uEmissiveStrength;
  uniform vec3 uStateTint;
  uniform float uStateAmount;
  uniform float uOpacity;

  varying vec3 vWorldPosition;
  varying vec3 vViewPosition;
  varying vec3 vViewNormal;
  varying vec2 vUv;

  float bandIndex(float lightValue) {
    if (lightValue < uThresholds.x) return 0.0;
    if (lightValue < uThresholds.y) return 1.0;
    if (uBandCount > 3.5 && lightValue < uThresholds.z) return 2.0;
    return uBandCount - 1.0;
  }

  float paintedHatch(vec2 pixelPosition) {
    vec2 cell = floor(pixelPosition * 0.5);
    float diagonalA = 1.0 - step(0.85, fract((cell.x + cell.y) * 0.2));
    float diagonalB = 1.0 - step(0.92, fract((cell.x - cell.y) * 0.142857));
    return min(diagonalA, diagonalB);
  }

  void main() {
    vec4 mapSample = texture2D(uMap, vUv);
    float alpha = mapSample.a * uOpacity;
    if (alpha < 0.025) discard;

    vec3 normalDirection = normalize(vViewNormal);
    vec3 viewDirection = normalize(-vViewPosition);
    vec3 viewSunDirection = normalize(mat3(viewMatrix) * uSunDirection);
    float diffuseSignal = dot(normalDirection, viewSunDirection) * 0.5 + 0.5;
    float hardShadow = step(0.72, getShadowMask());
    diffuseSignal *= mix(0.42, 1.0, hardShadow);
    float selectedBand = bandIndex(diffuseSignal);
    vec3 toonColor = texture2D(uRamp, vec2((selectedBand + 0.5) / uBandCount, 0.5)).rgb;

    vec3 halfVector = normalize(viewSunDirection + viewDirection);
    float specularSignal = pow(max(dot(normalDirection, halfVector), 0.0), 18.0);
    float rimSignal = pow(1.0 - max(dot(normalDirection, viewDirection), 0.0), 3.0);
    float hardHighlight = step(uHighlightThreshold, max(specularSignal, rimSignal * 0.78));
    toonColor = mix(toonColor, uHighlightColor, hardHighlight * 0.72);

    float darkestBand = 1.0 - step(0.5, selectedBand);
    float hatch = paintedHatch(gl_FragCoord.xy) * uHatchOpacity * uHatchEnabled * darkestBand;
    toonColor *= 1.0 - hatch;

    toonColor *= mapSample.rgb;
    toonColor = mix(toonColor, uStateTint, clamp(uStateAmount, 0.0, 1.0));
    toonColor += uEmissive * uEmissiveStrength;

    float atmosphereDistance = length(cameraPosition - vWorldPosition);
    float atmosphere = clamp(
      (atmosphereDistance - uAtmosphereNear) / max(0.001, uAtmosphereFar - uAtmosphereNear),
      0.0,
      1.0
    );
    atmosphere = floor(atmosphere * uAtmosphereSteps) / max(1.0, uAtmosphereSteps - 1.0);
    toonColor = mix(toonColor, uAtmosphereColor, atmosphere * uAtmosphereInfluence);

    gl_FragColor = vec4(toonColor, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function colorBytes(color: string): [number, number, number] {
  const encoded = new THREE.Color(color).convertLinearToSRGB();
  return [
    Math.round(THREE.MathUtils.clamp(encoded.r, 0, 1) * 255),
    Math.round(THREE.MathUtils.clamp(encoded.g, 0, 1) * 255),
    Math.round(THREE.MathUtils.clamp(encoded.b, 0, 1) * 255),
  ];
}

function createRampTexture(colors: readonly string[]): THREE.DataTexture {
  const pixels = new Uint8Array(colors.length * 4);
  colors.forEach((color, index) => {
    const [r, g, b] = colorBytes(color);
    const offset = index * 4;
    pixels[offset] = r;
    pixels[offset + 1] = g;
    pixels[offset + 2] = b;
    pixels[offset + 3] = 255;
  });
  const ramp = new THREE.DataTexture(pixels, colors.length, 1, THREE.RGBAFormat);
  ramp.colorSpace = THREE.SRGBColorSpace;
  ramp.magFilter = THREE.NearestFilter;
  ramp.minFilter = THREE.NearestFilter;
  ramp.generateMipmaps = false;
  ramp.needsUpdate = true;
  return ramp;
}

function resolvePalette(role: ToonSurfaceRole, override?: Partial<ToonPalette>): ToonPalette {
  const base = SURFACE_PALETTES[role];
  return {
    bands: override?.bands ?? base.bands,
    thresholds: override?.thresholds ?? base.thresholds,
    highlight: override?.highlight ?? base.highlight,
    highlightThreshold: override?.highlightThreshold ?? base.highlightThreshold,
    atmosphereInfluence: override?.atmosphereInfluence ?? base.atmosphereInfluence,
    hatchOpacity: override?.hatchOpacity ?? base.hatchOpacity,
  };
}

export class ToonSurfaceMaterial extends THREE.ShaderMaterial {
  readonly role: ToonSurfaceRole;
  private rampTexture: THREE.DataTexture;

  constructor(role: ToonSurfaceRole, options: ToonSurfaceOptions = {}) {
    const palette = resolvePalette(role, options.palette);
    const thresholds = palette.thresholds.length === 2
      ? new THREE.Vector3(palette.thresholds[0], palette.thresholds[1], 1)
      : new THREE.Vector3(palette.thresholds[0], palette.thresholds[1], palette.thresholds[2]);
    const rampTexture = createRampTexture(palette.bands);
    const opacity = options.opacity ?? 1;
    const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.lights]);
    Object.assign(uniforms, {
      uRamp: { value: rampTexture },
      uMap: { value: options.map ?? WHITE_PIXEL },
      uBandCount: { value: palette.bands.length },
      uThresholds: { value: thresholds },
      uSunDirection: { value: new THREE.Vector3(-0.42, 0.86, 0.31).normalize() },
      uHighlightColor: { value: new THREE.Color(palette.highlight) },
      uHighlightThreshold: { value: palette.highlightThreshold },
      uHatchOpacity: { value: palette.hatchOpacity },
      uHatchEnabled: { value: options.hatch === false ? 0 : 1 },
      uAtmosphereColor: { value: new THREE.Color('#9bd7d7') },
      uAtmosphereNear: { value: 115 },
      uAtmosphereFar: { value: 850 },
      uAtmosphereSteps: { value: 6 },
      uAtmosphereInfluence: { value: palette.atmosphereInfluence },
      uEmissive: { value: new THREE.Color(options.emissive ?? '#000000') },
      uEmissiveStrength: { value: options.emissiveStrength ?? 0 },
      uStateTint: { value: new THREE.Color('#4a332d') },
      uStateAmount: { value: 0 },
      uOpacity: { value: opacity },
    });
    super({
      name: `toon-${role}`,
      vertexShader,
      fragmentShader,
      uniforms,
      side: options.side ?? THREE.FrontSide,
      transparent: options.transparent ?? (opacity < 1 || options.map !== undefined),
      depthWrite: options.depthWrite ?? opacity >= 1,
      depthTest: true,
      toneMapped: true,
      lights: true,
      polygonOffset: options.polygonOffset ?? false,
      polygonOffsetFactor: options.polygonOffsetFactor ?? 0,
      polygonOffsetUnits: options.polygonOffsetUnits ?? 0,
    });
    this.role = role;
    this.rampTexture = rampTexture;
  }

  setSunDirection(direction: THREE.Vector3): this {
    (this.uniforms.uSunDirection.value as THREE.Vector3).copy(direction).normalize();
    return this;
  }

  setAtmosphere(settings: ToonAtmosphereSettings): this {
    (this.uniforms.uAtmosphereColor.value as THREE.Color).set(settings.color);
    this.uniforms.uAtmosphereNear.value = settings.near;
    this.uniforms.uAtmosphereFar.value = settings.far;
    this.uniforms.uAtmosphereSteps.value = Math.max(2, Math.round(settings.steps));
    return this;
  }

  setHatching(enabled: boolean, opacity?: number): this {
    this.uniforms.uHatchEnabled.value = enabled ? 1 : 0;
    if (opacity !== undefined) this.uniforms.uHatchOpacity.value = opacity;
    return this;
  }

  setOpacity(opacity: number): this {
    const value = THREE.MathUtils.clamp(opacity, 0, 1);
    this.uniforms.uOpacity.value = value;
    this.transparent = value < 1 || this.transparent;
    return this;
  }

  setEmission(color: THREE.ColorRepresentation, strength: number): this {
    (this.uniforms.uEmissive.value as THREE.Color).set(color);
    this.uniforms.uEmissiveStrength.value = Math.max(0, strength);
    return this;
  }

  setStateTint(color: THREE.ColorRepresentation, amount: number): this {
    (this.uniforms.uStateTint.value as THREE.Color).set(color);
    this.uniforms.uStateAmount.value = THREE.MathUtils.clamp(amount, 0, 1);
    return this;
  }

  replacePalette(palette: Partial<ToonPalette>): this {
    const resolved = resolvePalette(this.role, palette);
    const replacement = createRampTexture(resolved.bands);
    this.rampTexture.dispose();
    this.rampTexture = replacement;
    this.uniforms.uRamp.value = replacement;
    this.uniforms.uBandCount.value = resolved.bands.length;
    const thresholds = resolved.thresholds;
    (this.uniforms.uThresholds.value as THREE.Vector3).set(
      thresholds[0], thresholds[1], thresholds.length === 3 ? thresholds[2] : 1,
    );
    (this.uniforms.uHighlightColor.value as THREE.Color).set(resolved.highlight);
    this.uniforms.uHighlightThreshold.value = resolved.highlightThreshold;
    this.uniforms.uAtmosphereInfluence.value = resolved.atmosphereInfluence;
    this.uniforms.uHatchOpacity.value = resolved.hatchOpacity;
    return this;
  }

  override dispose(): void {
    this.rampTexture.dispose();
    super.dispose();
  }
}

export class ToonMaterialLibrary {
  private readonly materials = new Set<ToonSurfaceMaterial>();
  private readonly shared = new Map<ToonSurfaceRole, ToonSurfaceMaterial>();
  private readonly sunDirection = new THREE.Vector3(-0.42, 0.86, 0.31).normalize();
  private atmosphere: ToonAtmosphereSettings = { color: '#9bd7d7', near: 115, far: 850, steps: 6 };
  private hatching = true;

  get(role: ToonSurfaceRole): ToonSurfaceMaterial {
    const existing = this.shared.get(role);
    if (existing) return existing;
    const material = this.create(role);
    this.shared.set(role, material);
    return material;
  }

  create(role: ToonSurfaceRole, options: ToonSurfaceOptions = {}): ToonSurfaceMaterial {
    const material = new ToonSurfaceMaterial(role, { ...options, hatch: options.hatch ?? this.hatching });
    material.setSunDirection(this.sunDirection);
    material.setAtmosphere(this.atmosphere);
    this.materials.add(material);
    return material;
  }

  setSunDirection(direction: THREE.Vector3): void {
    this.sunDirection.copy(direction).normalize();
    for (const material of this.materials) material.setSunDirection(this.sunDirection);
  }

  setAtmosphere(settings: ToonAtmosphereSettings): void {
    this.atmosphere = { ...settings };
    for (const material of this.materials) material.setAtmosphere(settings);
  }

  setHatching(enabled: boolean): void {
    this.hatching = enabled;
    for (const material of this.materials) material.setHatching(enabled);
  }

  dispose(): void {
    for (const material of this.materials) material.dispose();
    this.materials.clear();
    this.shared.clear();
  }
}

export function getToonPalette(role: ToonSurfaceRole): ToonPalette {
  return SURFACE_PALETTES[role];
}
