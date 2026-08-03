import * as THREE from 'three';

export interface GraphicAtmosphereOptions {
  radius?: number;
  zenithColor?: THREE.ColorRepresentation;
  upperSkyColor?: THREE.ColorRepresentation;
  horizonColor?: THREE.ColorRepresentation;
  hazeColor?: THREE.ColorRepresentation;
  sunColor?: THREE.ColorRepresentation;
  cloudNearColor?: THREE.ColorRepresentation;
  cloudFarColor?: THREE.ColorRepresentation;
  sunDirection?: THREE.Vector3;
}

export interface LightShaftOptions {
  color?: THREE.ColorRepresentation;
  height?: number;
  radius?: number;
  opacity?: number;
  tilt?: number;
}

const skyVertexShader = /* glsl */ `
  varying vec3 vSkyDirection;

  void main() {
    vSkyDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const skyFragmentShader = /* glsl */ `
  uniform vec3 uZenithColor;
  uniform vec3 uUpperSkyColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uHazeColor;
  uniform vec3 uSunColor;
  uniform vec3 uCloudNearColor;
  uniform vec3 uCloudFarColor;
  uniform vec3 uSunDirection;
  uniform float uTime;
  uniform float uCloudLayers;

  varying vec3 vSkyDirection;

  float hash21(vec2 point) {
    point = fract(point * vec2(123.34, 456.21));
    point += dot(point, point + 45.32);
    return fract(point.x * point.y);
  }

  float valueNoise(vec2 point) {
    vec2 cell = floor(point);
    vec2 local = fract(point);
    local = local * local * (3.0 - 2.0 * local);
    float a = hash21(cell);
    float b = hash21(cell + vec2(1.0, 0.0));
    float c = hash21(cell + vec2(0.0, 1.0));
    float d = hash21(cell + vec2(1.0, 1.0));
    return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
  }

  float paintedCloud(vec2 point) {
    float shape = valueNoise(point) * 0.58;
    shape += valueNoise(point * 2.03 + 8.7) * 0.28;
    shape += valueNoise(point * 4.07 - 3.1) * 0.14;
    return shape;
  }

  void main() {
    vec3 direction = normalize(vSkyDirection);
    float elevation = direction.y * 0.5 + 0.5;
    vec3 sky = uHazeColor;
    sky = mix(sky, uHorizonColor, step(0.49, elevation));
    sky = mix(sky, uUpperSkyColor, step(0.64, elevation));
    sky = mix(sky, uZenithColor, step(0.82, elevation));

    vec2 projected = direction.xz / max(0.18, direction.y + 0.42);
    float horizonMask = smoothstep(0.5, 0.68, elevation) * (1.0 - smoothstep(0.88, 0.98, elevation));
    float farNoise = paintedCloud(projected * 1.45 + vec2(uTime * 0.004, -uTime * 0.002));
    float nearNoise = paintedCloud(projected * 2.5 + vec2(-uTime * 0.008, uTime * 0.003));
    float farCloud = step(0.61, farNoise) * horizonMask;
    float nearCloud = step(0.665, nearNoise) * horizonMask * step(1.5, uCloudLayers);
    sky = mix(sky, uCloudFarColor, farCloud * 0.62);
    sky = mix(sky, uCloudNearColor, nearCloud * 0.9);

    float sunAlignment = dot(direction, normalize(uSunDirection));
    float sunDisk = step(0.9962, sunAlignment);
    float sunRing = step(0.991, sunAlignment) - step(0.9945, sunAlignment);
    float graphicFlare = step(0.998, dot(direction, normalize(uSunDirection + vec3(-0.08, -0.055, 0.02))));
    sky = mix(sky, uSunColor, sunDisk);
    sky += uSunColor * sunRing * 0.18 + uSunColor * graphicFlare * 0.12;

    gl_FragColor = vec4(sky, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class GraphicAtmosphere {
  readonly root = new THREE.Group();
  readonly sunDirection: THREE.Vector3;
  private readonly sky: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;

  constructor(options: GraphicAtmosphereOptions = {}) {
    this.root.name = 'graphic-high-desert-atmosphere';
    this.sunDirection = options.sunDirection?.clone().normalize()
      ?? new THREE.Vector3(-0.42, 0.86, 0.31).normalize();
    const geometry = new THREE.SphereGeometry(options.radius ?? 920, 32, 18);
    const material = new THREE.ShaderMaterial({
      name: 'graphic-sky-sun-clouds',
      vertexShader: skyVertexShader,
      fragmentShader: skyFragmentShader,
      uniforms: {
        uZenithColor: { value: new THREE.Color(options.zenithColor ?? '#54b9ce') },
        uUpperSkyColor: { value: new THREE.Color(options.upperSkyColor ?? '#84d3dd') },
        uHorizonColor: { value: new THREE.Color(options.horizonColor ?? '#c1e7dc') },
        uHazeColor: { value: new THREE.Color(options.hazeColor ?? '#edcc93') },
        uSunColor: { value: new THREE.Color(options.sunColor ?? '#fff3c3') },
        uCloudNearColor: { value: new THREE.Color(options.cloudNearColor ?? '#fff7df') },
        uCloudFarColor: { value: new THREE.Color(options.cloudFarColor ?? '#b9d7d1') },
        uSunDirection: { value: this.sunDirection.clone() },
        uTime: { value: 0 },
        uCloudLayers: { value: 2 },
      },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: true,
    });
    this.sky = new THREE.Mesh(geometry, material);
    this.sky.name = 'painted-sky-dome';
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1000;
    this.root.add(this.sky);
  }

  update(camera: THREE.Camera, elapsedSeconds: number): void {
    this.root.position.copy(camera.position);
    this.sky.material.uniforms.uTime.value = elapsedSeconds;
  }

  setSunDirection(direction: THREE.Vector3): void {
    this.sunDirection.copy(direction).normalize();
    (this.sky.material.uniforms.uSunDirection.value as THREE.Vector3).copy(this.sunDirection);
  }

  setQuality(preset: 'low' | 'medium' | 'high'): void {
    this.sky.material.uniforms.uCloudLayers.value = preset === 'low' ? 1 : 2;
  }

  dispose(): void {
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.root.removeFromParent();
  }
}

/** Creates an intentionally simple, hard-sided shaft for rare authored canyon beats. */
export function createGeometricLightShaft(options: LightShaftOptions = {}): THREE.Mesh {
  const height = options.height ?? 18;
  const geometry = new THREE.ConeGeometry(options.radius ?? 3.4, height, 6, 1, true);
  geometry.translate(0, -height * 0.5, 0);
  const material = new THREE.ShaderMaterial({
    name: 'graphic-light-shaft',
    vertexShader: /* glsl */ `
      varying float vHeight;
      void main() {
        vHeight = clamp(-position.y / ${height.toFixed(3)}, 0.0, 1.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vHeight;
      void main() {
        float paintedBands = 0.35 + step(0.34, vHeight) * 0.2 + step(0.68, vHeight) * 0.2;
        gl_FragColor = vec4(uColor, uOpacity * paintedBands * (1.0 - vHeight * 0.35));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    uniforms: {
      uColor: { value: new THREE.Color(options.color ?? '#fff0b0') },
      uOpacity: { value: options.opacity ?? 0.11 },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: true,
  });
  const shaft = new THREE.Mesh(geometry, material);
  shaft.name = 'geometric-light-shaft';
  shaft.rotation.z = options.tilt ?? -0.18;
  shaft.renderOrder = 3;
  return shaft;
}
