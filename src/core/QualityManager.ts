import type { QualityPreset, QualitySettings } from '../types/contracts';

const PRESETS: Record<QualityPreset, QualitySettings> = {
  low: {
    preset: 'low', pixelRatio: 1, shadowResolution: 1024, terrainLOD: 1,
    foliageDensity: 0.45, particleDensity: 0.45, postProcessingScale: 0.7, edgePassEnabled: true,
  },
  medium: {
    preset: 'medium', pixelRatio: 1.25, shadowResolution: 1536, terrainLOD: 2,
    foliageDensity: 0.72, particleDensity: 0.72, postProcessingScale: 0.82, edgePassEnabled: true,
  },
  high: {
    preset: 'high', pixelRatio: 1.5, shadowResolution: 2048, terrainLOD: 3,
    foliageDensity: 1, particleDensity: 1, postProcessingScale: 1, edgePassEnabled: true,
  },
};

const SLOW_FRAME_MS = 22;
const CRITICAL_FRAME_MS = 50;
const SLOW_DOWNGRADE_SECONDS = 2.5;
const CRITICAL_DOWNGRADE_SECONDS = 0.75;

export class QualityManager {
  private settings: QualitySettings;
  private slowSeconds = 0;
  private criticalSeconds = 0;

  constructor(initial: QualityPreset = 'high') {
    this.settings = { ...PRESETS[initial] };
  }

  get current(): QualitySettings {
    return this.settings;
  }

  setPreset(preset: QualityPreset): QualitySettings {
    this.settings = { ...PRESETS[preset] };
    this.resetObservation();
    return this.settings;
  }

  observeFrame(frameMs: number): boolean {
    if (!Number.isFinite(frameMs) || frameMs < 0) return false;
    const frameSeconds = frameMs / 1000;
    if (frameMs > SLOW_FRAME_MS) this.slowSeconds += frameSeconds;
    else this.slowSeconds = Math.max(0, this.slowSeconds - frameSeconds * 1.8);

    if (frameMs > CRITICAL_FRAME_MS) this.criticalSeconds += frameSeconds;
    else this.criticalSeconds = Math.max(0, this.criticalSeconds - frameSeconds * 2.5);

    const sustainedSlowdown = this.slowSeconds >= SLOW_DOWNGRADE_SECONDS;
    const criticalSlowdown = this.criticalSeconds >= CRITICAL_DOWNGRADE_SECONDS;
    if ((!sustainedSlowdown && !criticalSlowdown) || this.settings.preset === 'low') return false;
    this.setPreset(this.settings.preset === 'high' ? 'medium' : 'low');
    return true;
  }

  private resetObservation(): void {
    this.slowSeconds = 0;
    this.criticalSeconds = 0;
  }
}
