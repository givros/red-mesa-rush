import * as THREE from 'three';

export const NPR_INK_COLOR = new THREE.Color('#063f46');

export interface InvertedHullOptions {
  color?: THREE.ColorRepresentation;
  thicknessPx?: number;
  worldThickness?: number;
  curvature?: number;
  distanceFadeStart?: number;
  distanceFadeEnd?: number;
  renderOrder?: number;
}

export interface OutlineQuality {
  enabled: boolean;
  thicknessScale: number;
}

const outlineVertexShader = /* glsl */ `
  uniform vec2 uViewport;
  uniform float uThicknessPx;
  uniform float uWorldThickness;
  uniform float uCurvature;
  uniform float uDistanceFadeStart;
  uniform float uDistanceFadeEnd;

  varying float vDistanceFade;

  void main() {
    vec3 transformed = position;
    vec3 objectNormal = normal;

    #ifdef USE_INSTANCING
      transformed = (instanceMatrix * vec4(transformed, 1.0)).xyz;
      objectNormal = normalize(mat3(instanceMatrix) * objectNormal);
    #endif

    vec3 viewPosition = (modelViewMatrix * vec4(transformed, 1.0)).xyz;
    vec3 viewNormal = normalize(normalMatrix * objectNormal);
    vec3 viewDirection = normalize(-viewPosition);
    float grazing = 1.0 - abs(dot(viewNormal, viewDirection));
    float strokeVariation = mix(1.0, 0.72 + grazing * 0.58, uCurvature);

    transformed += objectNormal * uWorldThickness * strokeVariation;
    vec4 clipPosition = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
    vec2 projectedNormal = (projectionMatrix * vec4(viewNormal, 0.0)).xy;
    float projectedLength = max(length(projectedNormal), 0.0001);
    vec2 pixelDirection = projectedNormal / projectedLength;
    vec2 pixelSize = 2.0 / max(uViewport, vec2(1.0));
    clipPosition.xy += pixelDirection * pixelSize * uThicknessPx * strokeVariation * clipPosition.w;

    float viewDistance = length(viewPosition);
    vDistanceFade = 1.0 - smoothstep(uDistanceFadeStart, uDistanceFadeEnd, viewDistance);
    gl_Position = clipPosition;
  }
`;

const outlineFragmentShader = /* glsl */ `
  uniform vec3 uInkColor;
  uniform float uEnabled;
  varying float vDistanceFade;

  void main() {
    if (uEnabled < 0.5 || vDistanceFade <= 0.001) discard;
    gl_FragColor = vec4(uInkColor, vDistanceFade);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function createOutlineMaterial(options: Required<InvertedHullOptions>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'npr-inverted-hull-ink',
    vertexShader: outlineVertexShader,
    fragmentShader: outlineFragmentShader,
    uniforms: {
      uViewport: { value: new THREE.Vector2(1280, 720) },
      uThicknessPx: { value: options.thicknessPx },
      uWorldThickness: { value: options.worldThickness },
      uCurvature: { value: options.curvature },
      uDistanceFadeStart: { value: options.distanceFadeStart },
      uDistanceFadeEnd: { value: options.distanceFadeEnd },
      uInkColor: { value: new THREE.Color(options.color) },
      uEnabled: { value: 1 },
    },
    side: THREE.BackSide,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    toneMapped: true,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
}

function resolveOptions(options: InvertedHullOptions = {}): Required<InvertedHullOptions> {
  return {
    color: options.color ?? NPR_INK_COLOR,
    thicknessPx: options.thicknessPx ?? 1.35,
    worldThickness: options.worldThickness ?? 0.004,
    curvature: options.curvature ?? 0.72,
    distanceFadeStart: options.distanceFadeStart ?? 90,
    distanceFadeEnd: options.distanceFadeEnd ?? 260,
    renderOrder: options.renderOrder ?? 1,
  };
}

/**
 * Cooperative object-space outline controller. Attach it only to silhouette-critical
 * meshes; the screen-space edge pass owns interior creases and contact edges.
 */
export class OutlineRegistry {
  private readonly material: THREE.ShaderMaterial;
  private readonly outlined = new Set<THREE.Mesh>();
  private readonly options: Required<InvertedHullOptions>;
  private qualityScale = 1;

  constructor(options: InvertedHullOptions = {}) {
    this.options = resolveOptions(options);
    this.material = createOutlineMaterial(this.options);
  }

  attach(source: THREE.Mesh, thicknessMultiplier = 1): THREE.Mesh {
    const outline = new THREE.Mesh(source.geometry, this.material);
    outline.name = `${source.name || 'mesh'}-ink-outline`;
    outline.frustumCulled = source.frustumCulled;
    outline.castShadow = false;
    outline.receiveShadow = false;
    outline.renderOrder = this.options.renderOrder;
    outline.userData.isNprOutline = true;
    outline.userData.outlineThicknessMultiplier = thicknessMultiplier;
    outline.onBeforeRender = () => {
      this.material.uniforms.uThicknessPx.value =
        this.options.thicknessPx * thicknessMultiplier * this.qualityScale;
    };
    source.add(outline);
    this.outlined.add(outline);
    return outline;
  }

  attachHierarchy(root: THREE.Object3D, predicate: (mesh: THREE.Mesh) => boolean = () => true): THREE.Mesh[] {
    const candidates: THREE.Mesh[] = [];
    root.traverse((object) => {
      if (object instanceof THREE.Mesh && !object.userData.isNprOutline && predicate(object)) {
        candidates.push(object);
      }
    });
    return candidates.map((mesh) => this.attach(mesh));
  }

  setViewport(width: number, height: number): void {
    (this.material.uniforms.uViewport.value as THREE.Vector2).set(
      Math.max(1, width),
      Math.max(1, height),
    );
  }

  setQuality(quality: Partial<OutlineQuality>): void {
    if (quality.enabled !== undefined) this.material.uniforms.uEnabled.value = quality.enabled ? 1 : 0;
    if (quality.thicknessScale !== undefined) this.qualityScale = Math.max(0.45, quality.thicknessScale);
  }

  setInkColor(color: THREE.ColorRepresentation): void {
    (this.material.uniforms.uInkColor.value as THREE.Color).set(color);
  }

  /** Used by the packed-normal pass so silhouette shells are not rendered twice. */
  setRenderVisibility(visible: boolean): void {
    for (const outline of this.outlined) outline.visible = visible;
  }

  dispose(): void {
    for (const outline of this.outlined) {
      outline.removeFromParent();
      outline.onBeforeRender = () => undefined;
    }
    this.outlined.clear();
    this.material.dispose();
  }
}

export function attachInvertedHullOutline(
  source: THREE.Mesh,
  options: InvertedHullOptions = {},
): { outline: THREE.Mesh; registry: OutlineRegistry } {
  const registry = new OutlineRegistry(options);
  const outline = registry.attach(source);
  return { outline, registry };
}
