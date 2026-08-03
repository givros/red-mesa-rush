import * as THREE from 'three';

export interface ColorGradeSettings {
  contrast: number;
  saturation: number;
  shadowTint: THREE.ColorRepresentation;
  highlightTint: THREE.ColorRepresentation;
  tintStrength: number;
  posterizeSteps: number;
  vignette: number;
  bloomThreshold: number;
  bloomStrength: number;
}

export const DEFAULT_COLOR_GRADE: ColorGradeSettings = {
  contrast: 1.08,
  saturation: 1.09,
  shadowTint: '#073f46',
  highlightTint: '#ffd89b',
  tintStrength: 0.1,
  posterizeSteps: 40,
  vignette: 0.085,
  bloomThreshold: 0.965,
  bloomStrength: 0.16,
};

export const colorGradeShaderPars = /* glsl */ `
  uniform float uGradeContrast;
  uniform float uGradeSaturation;
  uniform vec3 uGradeShadowTint;
  uniform vec3 uGradeHighlightTint;
  uniform float uGradeTintStrength;
  uniform float uPosterizeSteps;
  uniform float uVignette;
  uniform float uBloomThreshold;
  uniform float uBloomStrength;

  float nprLuminance(vec3 color) {
    return dot(color, vec3(0.2126, 0.7152, 0.0722));
  }

  vec3 nprColorGrade(vec3 color, vec2 uv) {
    color = (color - 0.5) * uGradeContrast + 0.5;
    float luminance = nprLuminance(color);
    color = mix(vec3(luminance), color, uGradeSaturation);
    float shadowWeight = 1.0 - smoothstep(0.18, 0.52, luminance);
    float highlightWeight = smoothstep(0.58, 0.96, luminance);
    color = mix(color, color * uGradeShadowTint * 2.0, shadowWeight * uGradeTintStrength);
    color = mix(color, color * uGradeHighlightTint * 1.2, highlightWeight * uGradeTintStrength);
    color = floor(max(color, 0.0) * uPosterizeSteps + 0.5) / uPosterizeSteps;
    float edgeDistance = length((uv - 0.5) * vec2(1.0, 0.72));
    color *= 1.0 - smoothstep(0.28, 0.72, edgeDistance) * uVignette;
    return color;
  }
`;

export function createColorGradeUniforms(
  settings: ColorGradeSettings = DEFAULT_COLOR_GRADE,
): Record<string, THREE.IUniform> {
  return {
    uGradeContrast: { value: settings.contrast },
    uGradeSaturation: { value: settings.saturation },
    uGradeShadowTint: { value: new THREE.Color(settings.shadowTint) },
    uGradeHighlightTint: { value: new THREE.Color(settings.highlightTint) },
    uGradeTintStrength: { value: settings.tintStrength },
    uPosterizeSteps: { value: settings.posterizeSteps },
    uVignette: { value: settings.vignette },
    uBloomThreshold: { value: settings.bloomThreshold },
    uBloomStrength: { value: settings.bloomStrength },
  };
}

export function updateColorGradeUniforms(
  uniforms: Record<string, THREE.IUniform>,
  settings: Partial<ColorGradeSettings>,
): void {
  if (settings.contrast !== undefined) uniforms.uGradeContrast.value = settings.contrast;
  if (settings.saturation !== undefined) uniforms.uGradeSaturation.value = settings.saturation;
  if (settings.shadowTint !== undefined) {
    (uniforms.uGradeShadowTint.value as THREE.Color).set(settings.shadowTint);
  }
  if (settings.highlightTint !== undefined) {
    (uniforms.uGradeHighlightTint.value as THREE.Color).set(settings.highlightTint);
  }
  if (settings.tintStrength !== undefined) uniforms.uGradeTintStrength.value = settings.tintStrength;
  if (settings.posterizeSteps !== undefined) uniforms.uPosterizeSteps.value = settings.posterizeSteps;
  if (settings.vignette !== undefined) uniforms.uVignette.value = settings.vignette;
  if (settings.bloomThreshold !== undefined) uniforms.uBloomThreshold.value = settings.bloomThreshold;
  if (settings.bloomStrength !== undefined) uniforms.uBloomStrength.value = settings.bloomStrength;
}
