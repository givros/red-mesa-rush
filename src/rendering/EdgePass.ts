import * as THREE from 'three';
import {
  colorGradeShaderPars,
  createColorGradeUniforms,
  DEFAULT_COLOR_GRADE,
  type ColorGradeSettings,
  updateColorGradeUniforms,
} from './ColorGradePass';

export interface EdgePassSettings {
  inkColor: THREE.ColorRepresentation;
  edgeStrength: number;
  depthThreshold: number;
  normalThreshold: number;
  atmosphereColor: THREE.ColorRepresentation;
  atmosphereNear: number;
  atmosphereFar: number;
  atmosphereSteps: number;
  atmosphereStrength: number;
}

const DEFAULT_EDGE_SETTINGS: EdgePassSettings = {
  inkColor: '#063f46',
  edgeStrength: 0.72,
  depthThreshold: 0.006,
  normalThreshold: 0.22,
  atmosphereColor: '#9bd7d7',
  atmosphereNear: 115,
  atmosphereFar: 850,
  atmosphereSteps: 6,
  atmosphereStrength: 0.62,
};

const fullscreenVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const edgeFragmentShader = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tDepth;
  uniform sampler2D tNormal;
  uniform vec2 uResolution;
  uniform float uCameraNear;
  uniform float uCameraFar;
  uniform vec3 uInkColor;
  uniform float uEdgeStrength;
  uniform float uDepthThreshold;
  uniform float uNormalThreshold;
  uniform vec3 uAtmosphereColor;
  uniform float uAtmosphereNear;
  uniform float uAtmosphereFar;
  uniform float uAtmosphereSteps;
  uniform float uAtmosphereStrength;

  varying vec2 vUv;

  ${colorGradeShaderPars}

  float viewDistance(float depth) {
    float viewZ = (uCameraNear * uCameraFar) /
      ((uCameraFar - uCameraNear) * depth - uCameraFar);
    return -viewZ;
  }

  vec3 decodedNormal(vec2 uv) {
    return normalize(texture2D(tNormal, uv).xyz * 2.0 - 1.0);
  }

  void main() {
    vec2 texel = 1.0 / max(uResolution, vec2(1.0));
    vec2 leftUv = vUv - vec2(texel.x, 0.0);
    vec2 rightUv = vUv + vec2(texel.x, 0.0);
    vec2 downUv = vUv - vec2(0.0, texel.y);
    vec2 upUv = vUv + vec2(0.0, texel.y);

    vec3 centerColor = texture2D(tColor, vUv).rgb;
    vec3 leftColor = texture2D(tColor, leftUv).rgb;
    vec3 rightColor = texture2D(tColor, rightUv).rgb;
    vec3 downColor = texture2D(tColor, downUv).rgb;
    vec3 upColor = texture2D(tColor, upUv).rgb;

    float centerDepthRaw = texture2D(tDepth, vUv).x;
    float centerDepth = viewDistance(centerDepthRaw);
    float leftDepth = viewDistance(texture2D(tDepth, leftUv).x);
    float rightDepth = viewDistance(texture2D(tDepth, rightUv).x);
    float downDepth = viewDistance(texture2D(tDepth, downUv).x);
    float upDepth = viewDistance(texture2D(tDepth, upUv).x);
    float depthDelta = max(
      max(abs(centerDepth - leftDepth), abs(centerDepth - rightDepth)),
      max(abs(centerDepth - downDepth), abs(centerDepth - upDepth))
    ) / max(1.0, centerDepth);
    float depthEdge = smoothstep(uDepthThreshold, uDepthThreshold * 3.4, depthDelta);

    vec3 centerNormal = decodedNormal(vUv);
    float normalDelta = max(
      max(length(centerNormal - decodedNormal(leftUv)), length(centerNormal - decodedNormal(rightUv))),
      max(length(centerNormal - decodedNormal(downUv)), length(centerNormal - decodedNormal(upUv)))
    );
    float normalEdge = smoothstep(uNormalThreshold, uNormalThreshold * 2.4, normalDelta);
    float hasGeometry = 1.0 - step(0.99995, centerDepthRaw);
    float edge = clamp(max(depthEdge, normalEdge * hasGeometry) * uEdgeStrength, 0.0, 0.88);

    float atmosphere = clamp(
      (centerDepth - uAtmosphereNear) / max(0.001, uAtmosphereFar - uAtmosphereNear),
      0.0,
      1.0
    );
    atmosphere = floor(atmosphere * uAtmosphereSteps) / max(1.0, uAtmosphereSteps - 1.0);
    atmosphere *= hasGeometry * uAtmosphereStrength;
    vec3 color = mix(centerColor, uAtmosphereColor, atmosphere);

    vec3 brightestNeighbor = max(max(leftColor, rightColor), max(downColor, upColor));
    float hardBloom = step(uBloomThreshold, nprLuminance(brightestNeighbor));
    color += brightestNeighbor * hardBloom * uBloomStrength;
    color = mix(color, uInkColor, edge);
    color = nprColorGrade(color, vUv);

    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

export class EdgeColorGradePass {
  readonly material: THREE.ShaderMaterial;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  constructor(
    edgeSettings: Partial<EdgePassSettings> = {},
    colorGrade: ColorGradeSettings = DEFAULT_COLOR_GRADE,
  ) {
    const settings = { ...DEFAULT_EDGE_SETTINGS, ...edgeSettings };
    const uniforms: Record<string, THREE.IUniform> = {
      tColor: { value: null },
      tDepth: { value: null },
      tNormal: { value: null },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uCameraNear: { value: 0.1 },
      uCameraFar: { value: 1000 },
      uInkColor: { value: new THREE.Color(settings.inkColor) },
      uEdgeStrength: { value: settings.edgeStrength },
      uDepthThreshold: { value: settings.depthThreshold },
      uNormalThreshold: { value: settings.normalThreshold },
      uAtmosphereColor: { value: new THREE.Color(settings.atmosphereColor) },
      uAtmosphereNear: { value: settings.atmosphereNear },
      uAtmosphereFar: { value: settings.atmosphereFar },
      uAtmosphereSteps: { value: settings.atmosphereSteps },
      uAtmosphereStrength: { value: settings.atmosphereStrength },
      ...createColorGradeUniforms(colorGrade),
    };
    this.material = new THREE.ShaderMaterial({
      name: 'npr-depth-normal-edge-color-grade',
      vertexShader: fullscreenVertexShader,
      fragmentShader: edgeFragmentShader,
      uniforms,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  setInputs(color: THREE.Texture, depth: THREE.Texture, normal: THREE.Texture): void {
    this.material.uniforms.tColor.value = color;
    this.material.uniforms.tDepth.value = depth;
    this.material.uniforms.tNormal.value = normal;
  }

  setSize(width: number, height: number): void {
    (this.material.uniforms.uResolution.value as THREE.Vector2).set(
      Math.max(1, width),
      Math.max(1, height),
    );
  }

  setCamera(camera: THREE.PerspectiveCamera): void {
    this.material.uniforms.uCameraNear.value = camera.near;
    this.material.uniforms.uCameraFar.value = camera.far;
  }

  setEdgeSettings(settings: Partial<EdgePassSettings>): void {
    const uniforms = this.material.uniforms;
    if (settings.inkColor !== undefined) (uniforms.uInkColor.value as THREE.Color).set(settings.inkColor);
    if (settings.edgeStrength !== undefined) uniforms.uEdgeStrength.value = settings.edgeStrength;
    if (settings.depthThreshold !== undefined) uniforms.uDepthThreshold.value = settings.depthThreshold;
    if (settings.normalThreshold !== undefined) uniforms.uNormalThreshold.value = settings.normalThreshold;
    if (settings.atmosphereColor !== undefined) {
      (uniforms.uAtmosphereColor.value as THREE.Color).set(settings.atmosphereColor);
    }
    if (settings.atmosphereNear !== undefined) uniforms.uAtmosphereNear.value = settings.atmosphereNear;
    if (settings.atmosphereFar !== undefined) uniforms.uAtmosphereFar.value = settings.atmosphereFar;
    if (settings.atmosphereSteps !== undefined) uniforms.uAtmosphereSteps.value = settings.atmosphereSteps;
    if (settings.atmosphereStrength !== undefined) {
      uniforms.uAtmosphereStrength.value = settings.atmosphereStrength;
    }
  }

  setColorGrade(settings: Partial<ColorGradeSettings>): void {
    updateColorGradeUniforms(this.material.uniforms, settings);
  }

  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null): void {
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.quad.geometry.dispose();
    this.material.dispose();
  }
}
