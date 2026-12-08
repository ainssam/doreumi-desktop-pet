import * as THREE from 'three';

/**
 * 도름이 몸과 입은 아이템을 한 가지 색 보정으로 마무리한다(상점·홈·도름스쿨 모두).
 * 형 지시 2026-11-16: "똑같이 맞춰. 그리고 애초에 색 왜곡이 크지않게 하고 빛의영향도 적당히".
 *
 * 예전에는 상점이 AgX 곡선(색을 회색 쪽으로 누른다), 도름스쿨은 몸만 AgX·옷은 Neutral 이라 같은 색 코드가
 * 몸과 가발에서 다르게 보였다. 이제는
 *  1) 고른 색(albedo)을 기준으로 빛 받은 색과 반씩 섞어 명암을 줄이고(DOREUMI_SHADE),
 *  2) 장면마다 잰 노출로 정면 밝기가 고른 색과 같아지게 하고,
 *  3) 아주 밝은 곳만 살짝 눌러(하이라이트 압축) 색상·채도는 거의 그대로 둔다.
 * 밤에는 doreumiLevel 이 내려가 함께 어두워진다. 렌더러의 색 곡선은 쓰지 않는다(toneMapped = false).
 */
export const DOREUMI_SHADE = 0.55;

export type DoreumiToneUniforms = {
  doreumiExposure: { value: number };
  doreumiLevel: { value: number };
  doreumiShade: { value: number };
};

export function createDoreumiToneUniforms(exposure: number): DoreumiToneUniforms {
  return { doreumiExposure: { value: exposure }, doreumiLevel: { value: 1 }, doreumiShade: { value: DOREUMI_SHADE } };
}

/** `#include <common>` 뒤에 들어갈 선언. */
export const DOREUMI_TONE_PARS = `uniform float doreumiExposure;
uniform float doreumiLevel;
uniform float doreumiShade;
vec3 doreumiCompress(vec3 c) {
  const float start = 0.8;
  const float desaturation = 0.15;
  float peak = max(c.r, max(c.g, c.b));
  if (peak < start) return c;
  float d = 1. - start;
  float newPeak = 1. - d * d / (peak + d - start);
  c *= newPeak / peak;
  float g = 1. - 1. / (desaturation * (peak - newPeak) + 1.);
  return mix(c, vec3(newPeak), g);
}
`;

/** `#include <tonemapping_fragment>` 자리에 들어갈 마무리. 빛 받은 색과 고른 색을 섞은 뒤 밝은 곳만 누른다. */
export function doreumiToneFragment(emissive: boolean) {
  const flat = emissive ? 'diffuseColor.rgb * doreumiLevel + totalEmissiveRadiance' : 'diffuseColor.rgb * doreumiLevel';
  return `gl_FragColor.rgb = doreumiCompress(mix(${flat}, gl_FragColor.rgb * doreumiExposure, doreumiShade));`;
}

/** 이미 셰이더를 고치는 재질(도름이 몸)에서 onBeforeCompile 안에서 부른다. */
export function injectDoreumiTone(shader: THREE.WebGLProgramParametersWithUniforms, uniforms: DoreumiToneUniforms) {
  Object.assign(shader.uniforms, uniforms);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${DOREUMI_TONE_PARS}`)
    .replace('#include <tonemapping_fragment>', doreumiToneFragment(shader.fragmentShader.includes('totalEmissiveRadiance')));
}

const toned = new WeakSet<THREE.Material>();

/**
 * 아이템 재질 하나에 같은 마무리를 입힌다. 이미 입혔으면 그대로 둔다.
 * 빛 받는 재질(Standard·Physical)은 몸과 같은 섞기를, 빛을 안 받는 재질(unlit 아이템, MeshBasic)은 고른 색을 같은 곡선에만 통과시킨다.
 */
export function applyDoreumiTone(material: THREE.Material, uniforms: DoreumiToneUniforms) {
  const lit = material instanceof THREE.MeshStandardMaterial;
  if (!(lit || material instanceof THREE.MeshBasicMaterial) || toned.has(material)) return;
  toned.add(material);
  material.toneMapped = false;
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    previous?.call(material, shader, renderer);
    if (lit) { injectDoreumiTone(shader, uniforms); return; }
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${DOREUMI_TONE_PARS}`)
      .replace('#include <tonemapping_fragment>', 'gl_FragColor.rgb = doreumiCompress(gl_FragColor.rgb * doreumiLevel);');
  };
  material.customProgramCacheKey = () => `${previousKey.call(material)}|doreumi-tone-v1`;
  material.needsUpdate = true;
}

/** 아이템·소품 묶음 전체에 입힌다. skip(등불 유리처럼 스스로 빛나는 판)은 원래 마무리를 둔다. */
export function applyDoreumiToneTree(roots: readonly THREE.Object3D[], uniforms: DoreumiToneUniforms, skip?: THREE.Material) {
  for (const root of roots) root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) if (material !== skip) applyDoreumiTone(material, uniforms);
  });
}
