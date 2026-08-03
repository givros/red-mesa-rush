import * as THREE from 'three';
import type { QualitySettings } from '../types/contracts';
import { ToonMaterialLibrary } from './ToonMaterial';

export interface NPRLightingOptions {
  sunColor?: THREE.ColorRepresentation;
  skyFillColor?: THREE.ColorRepresentation;
  groundFillColor?: THREE.ColorRepresentation;
  sunIntensity?: number;
  fillIntensity?: number;
  shadowResolution?: number;
  shadowExtent?: number;
}

/** Bright, compact key/fill rig aligned with the toon-material sun uniform. */
export class NPRLightingRig {
  readonly root = new THREE.Group();
  readonly sun: THREE.DirectionalLight;
  readonly fill: THREE.HemisphereLight;
  readonly sunDirection = new THREE.Vector3(-0.42, 0.86, 0.31).normalize();

  constructor(
    private readonly materials: ToonMaterialLibrary,
    options: NPRLightingOptions = {},
  ) {
    this.root.name = 'npr-bright-daylight-rig';
    this.fill = new THREE.HemisphereLight(
      options.skyFillColor ?? '#c9f1e9',
      options.groundFillColor ?? '#27595b',
      options.fillIntensity ?? 1.15,
    );
    this.fill.name = 'npr-pale-sky-deep-turquoise-fill';
    this.sun = new THREE.DirectionalLight(options.sunColor ?? '#fff0b4', options.sunIntensity ?? 3.2);
    this.sun.name = 'npr-hard-high-desert-sun';
    this.sun.castShadow = true;
    this.sun.position.copy(this.sunDirection).multiplyScalar(26);
    this.sun.target.name = 'npr-sun-target';
    this.sun.shadow.mapSize.set(options.shadowResolution ?? 2048, options.shadowResolution ?? 2048);
    this.sun.shadow.bias = -0.00025;
    this.sun.shadow.normalBias = 0.025;
    this.sun.shadow.radius = 0;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 80;
    this.setShadowExtent(options.shadowExtent ?? 24);
    this.root.add(this.fill, this.sun, this.sun.target);
    this.materials.setSunDirection(this.sunDirection);
  }

  follow(position: THREE.Vector3): void {
    this.sun.target.position.copy(position);
    this.sun.position.copy(position).addScaledVector(this.sunDirection, 26);
  }

  setDirection(direction: THREE.Vector3): void {
    this.sunDirection.copy(direction).normalize();
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDirection, 26);
    this.materials.setSunDirection(this.sunDirection);
  }

  setQuality(settings: Pick<QualitySettings, 'shadowResolution'>): void {
    const resolution = Math.max(256, Math.round(settings.shadowResolution));
    if (this.sun.shadow.mapSize.x === resolution) return;
    this.sun.shadow.mapSize.set(resolution, resolution);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
  }

  setShadowExtent(extent: number): void {
    const distance = Math.max(4, extent);
    const camera = this.sun.shadow.camera;
    camera.left = -distance;
    camera.right = distance;
    camera.top = distance;
    camera.bottom = -distance;
    camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.sun.shadow.map?.dispose();
    this.root.removeFromParent();
  }
}

export function createNPRLightingRig(
  materials: ToonMaterialLibrary,
  options: NPRLightingOptions = {},
): NPRLightingRig {
  return new NPRLightingRig(materials, options);
}
