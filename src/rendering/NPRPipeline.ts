import * as THREE from 'three';
import type { QualityPreset, QualitySettings } from '../types/contracts';
import { GraphicAtmosphere, type GraphicAtmosphereOptions } from './AtmospherePass';
import { type ColorGradeSettings } from './ColorGradePass';
import { EdgeColorGradePass, type EdgePassSettings } from './EdgePass';
import { OutlineRegistry } from './OutlinePass';
import { ToonMaterialLibrary } from './ToonMaterial';

export interface NPRPipelineOptions {
  materials?: ToonMaterialLibrary;
  outlines?: OutlineRegistry;
  atmosphere?: GraphicAtmosphere;
  atmosphereOptions?: GraphicAtmosphereOptions;
  edge?: Partial<EdgePassSettings>;
  colorGrade?: ColorGradeSettings;
  postProcessingScale?: number;
  edgePassEnabled?: boolean;
}

export interface NPRPipelineQuality {
  preset?: QualityPreset;
  postProcessingScale: number;
  edgePassEnabled: boolean;
  hatchingEnabled?: boolean;
  outlineThicknessScale?: number;
  atmosphereSteps?: number;
}

export interface NPRPipelineDiagnostics {
  enabled: boolean;
  passes: number;
  width: number;
  height: number;
  postProcessingScale: number;
  normalAwareEdges: boolean;
  atmosphereSteps: number;
}

function createColorTarget(): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  target.texture.name = 'npr-scene-color';
  target.texture.colorSpace = THREE.NoColorSpace;
  target.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  target.depthTexture.name = 'npr-scene-depth';
  target.depthTexture.format = THREE.DepthFormat;
  target.depthTexture.minFilter = THREE.NearestFilter;
  target.depthTexture.magFilter = THREE.NearestFilter;
  return target;
}

function createNormalTarget(): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  target.texture.name = 'npr-scene-normals';
  target.texture.colorSpace = THREE.NoColorSpace;
  return target;
}

/**
 * Small, measured NPR composer: one beauty render, one packed normal render and one
 * fused edge/atmosphere/color-grade fullscreen pass. It deliberately avoids a chain
 * of full-resolution effects so high-DPI play remains predictable.
 */
export class NPRPipeline {
  readonly materials: ToonMaterialLibrary;
  readonly outlines: OutlineRegistry;
  readonly atmosphere: GraphicAtmosphere;

  private readonly colorTarget = createColorTarget();
  private readonly normalTarget = createNormalTarget();
  private readonly normalMaterial = new THREE.MeshNormalMaterial({ flatShading: false });
  private readonly finalPass: EdgeColorGradePass;
  private readonly drawingBufferSize = new THREE.Vector2();
  private readonly savedClearColor = new THREE.Color();
  private readonly ownsMaterials: boolean;
  private readonly ownsOutlines: boolean;
  private readonly ownsAtmosphere: boolean;
  private attachedScene: THREE.Scene | null = null;
  private enabled: boolean;
  private postProcessingScale: number;
  private width = 1;
  private height = 1;
  private atmosphereSteps = 6;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    options: NPRPipelineOptions = {},
  ) {
    this.ownsMaterials = options.materials === undefined;
    this.ownsOutlines = options.outlines === undefined;
    this.ownsAtmosphere = options.atmosphere === undefined;
    this.materials = options.materials ?? new ToonMaterialLibrary();
    this.outlines = options.outlines ?? new OutlineRegistry();
    this.atmosphere = options.atmosphere ?? new GraphicAtmosphere(options.atmosphereOptions);
    this.finalPass = new EdgeColorGradePass(options.edge, options.colorGrade);
    this.postProcessingScale = options.postProcessingScale ?? 1;
    this.enabled = options.edgePassEnabled ?? true;

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.02;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.BasicShadowMap;
    this.materials.setSunDirection(this.atmosphere.sunDirection);
    this.resizeFromRenderer();
  }

  attachAtmosphere(scene: THREE.Scene): void {
    if (this.attachedScene === scene) return;
    this.atmosphere.root.removeFromParent();
    scene.add(this.atmosphere.root);
    this.attachedScene = scene;
  }

  resizeFromRenderer(): void {
    this.renderer.getDrawingBufferSize(this.drawingBufferSize);
    this.width = Math.max(1, Math.floor(this.drawingBufferSize.x * this.postProcessingScale));
    this.height = Math.max(1, Math.floor(this.drawingBufferSize.y * this.postProcessingScale));
    this.colorTarget.setSize(this.width, this.height);
    this.normalTarget.setSize(this.width, this.height);
    this.finalPass.setSize(this.width, this.height);
    this.outlines.setViewport(this.drawingBufferSize.x, this.drawingBufferSize.y);
  }

  setQuality(settings: NPRPipelineQuality | QualitySettings): void {
    const preset = settings.preset;
    this.postProcessingScale = THREE.MathUtils.clamp(settings.postProcessingScale, 0.5, 1);
    this.enabled = settings.edgePassEnabled;
    const hatching = 'hatchingEnabled' in settings
      ? settings.hatchingEnabled ?? true
      : preset !== 'low';
    const outlineScale = 'outlineThicknessScale' in settings
      ? settings.outlineThicknessScale ?? 1
      : preset === 'low' ? 0.86 : preset === 'medium' ? 0.94 : 1;
    this.atmosphereSteps = 'atmosphereSteps' in settings
      ? settings.atmosphereSteps ?? 6
      : preset === 'low' ? 4 : preset === 'medium' ? 5 : 6;
    this.materials.setHatching(hatching);
    this.materials.setAtmosphere({ color: '#9bd7d7', near: 115, far: 850, steps: this.atmosphereSteps });
    this.outlines.setQuality({ enabled: true, thicknessScale: outlineScale });
    this.atmosphere.setQuality(preset ?? 'high');
    this.finalPass.setEdgeSettings({ atmosphereSteps: this.atmosphereSteps });
    this.resizeFromRenderer();
  }

  setColorGrade(settings: Partial<ColorGradeSettings>): void {
    this.finalPass.setColorGrade(settings);
  }

  setEdgeSettings(settings: Partial<EdgePassSettings>): void {
    this.finalPass.setEdgeSettings(settings);
  }

  setSunDirection(direction: THREE.Vector3): void {
    this.atmosphere.setSunDirection(direction);
    this.materials.setSunDirection(direction);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, elapsedSeconds = 0): void {
    this.atmosphere.update(camera, elapsedSeconds);
    this.renderer.getDrawingBufferSize(this.drawingBufferSize);
    const expectedWidth = Math.max(1, Math.floor(this.drawingBufferSize.x * this.postProcessingScale));
    const expectedHeight = Math.max(1, Math.floor(this.drawingBufferSize.y * this.postProcessingScale));
    if (expectedWidth !== this.width || expectedHeight !== this.height) this.resizeFromRenderer();

    if (!this.enabled) {
      this.renderer.render(scene, camera);
      return;
    }

    const previousTarget = this.renderer.getRenderTarget();
    const previousOverride = scene.overrideMaterial;
    const previousAutoClear = this.renderer.autoClear;
    const previousInfoAutoReset = this.renderer.info.autoReset;
    const previousShadowAutoUpdate = this.renderer.shadowMap.autoUpdate;
    const previousClearAlpha = this.renderer.getClearAlpha();
    this.renderer.getClearColor(this.savedClearColor);
    this.renderer.autoClear = true;
    this.renderer.info.autoReset = false;
    this.renderer.info.reset();
    try {
      this.renderer.setRenderTarget(this.colorTarget);
      this.renderer.clear();
      this.renderer.render(scene, camera);

      // The beauty pass already refreshed hard shadows. Reusing them avoids a second
      // shadow-map traversal for the packed-normal render.
      this.renderer.shadowMap.autoUpdate = false;
      this.outlines.setRenderVisibility(false);
      scene.overrideMaterial = this.normalMaterial;
      this.renderer.setClearColor(0x8080ff, 1);
      this.renderer.setRenderTarget(this.normalTarget);
      this.renderer.clear();
      this.renderer.render(scene, camera);

      const depthTexture = this.colorTarget.depthTexture;
      if (depthTexture) {
        this.finalPass.setInputs(this.colorTarget.texture, depthTexture, this.normalTarget.texture);
        this.finalPass.setCamera(camera);
        this.finalPass.render(this.renderer, previousTarget);
      }
    } finally {
      scene.overrideMaterial = previousOverride;
      this.outlines.setRenderVisibility(true);
      this.renderer.setClearColor(this.savedClearColor, previousClearAlpha);
      this.renderer.setRenderTarget(previousTarget);
      this.renderer.shadowMap.autoUpdate = previousShadowAutoUpdate;
      this.renderer.info.autoReset = previousInfoAutoReset;
      this.renderer.autoClear = previousAutoClear;
    }
  }

  getDiagnostics(): NPRPipelineDiagnostics {
    return {
      enabled: this.enabled,
      passes: this.enabled ? 3 : 1,
      width: this.width,
      height: this.height,
      postProcessingScale: this.postProcessingScale,
      normalAwareEdges: true,
      atmosphereSteps: this.atmosphereSteps,
    };
  }

  dispose(): void {
    this.colorTarget.dispose();
    this.normalTarget.dispose();
    this.normalMaterial.dispose();
    this.finalPass.dispose();
    if (this.ownsAtmosphere) this.atmosphere.dispose();
    else this.atmosphere.root.removeFromParent();
    if (this.ownsOutlines) this.outlines.dispose();
    if (this.ownsMaterials) this.materials.dispose();
    this.attachedScene = null;
  }
}
