'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { DoreumiFacing, DoreumiInspection, DoreumiRenderer } from '@/lib/doreumi/motion-runtime';
import { dressKey, type DoreumiDress } from '@/lib/doreumi/items';
import type { DoreumiLook } from '@/lib/doreumi/seasons';
import type { DoreumiStageHandler } from '@/lib/doreumi/motion-travel';
import { fetchTwice } from '@/lib/doreumi/motion-retry';

// Same numbers as DOREUMI_STABLE_FRAMING in motion-runtime (kept here so the heavy runtime stays lazily loaded).
const STABLE = { top: .32, bottom: .25, side: .25 };
export type DoreumiAvatarStatus = 'loading' | 'ready' | 'fallback';
/** 그래픽 연결이 끊긴 뒤 돌아오기를 숨긴 채 기다리는 시간, 다시 붙여 3D 로 되살리는 최대 횟수. */
const CONTEXT_RESTORE_WAIT_MS = 8000;
const CONTEXT_RESTORES_MAX = 3;

export type DoreumiAvatarHandle = {
  setAction: (action: string) => void;
  seek: (action: string, seconds: number) => void;
  play: () => void;
  inspect: () => DoreumiInspection | null;
  setExpression: (expression: string) => Promise<void>;
  setFacing: (facing: DoreumiFacing) => void;
  setSkeletonVisible: (visible: boolean) => void;
  loadAction: (action: string) => Promise<void>;
  setViewAngle: (degrees: number) => void;
  /** 위아래로 돌려 보기(도). 90 이면 정수리, -90 이면 발바닥 쪽에서 본다. */
  setViewTilt: (degrees: number, render?: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  setSeason: (season: DoreumiLook | 'auto') => void;
  setLocomotionRate: (rate: number) => void;
  capture: () => string | undefined;
  /** 도름이 안내 수첩의 선생님 차림(안경·콧수염)과 가리키기. */
  setTeacher: (on: boolean) => void;
  pointAt: (ndc: { x: number; y: number } | null, side?: 'L' | 'R') => void;
  handScreen: () => { x: number; y: number } | null;
  /** 몸과 아이템이 차지하는 가로 범위. 아바타 상자(이 컴포넌트) 왼쪽 기준 비율이다(넓힌 캔버스 여백을 뺀 값, 0 보다 작거나 1 보다 클 수 있다). */
  screenExtent: () => { left: number; right: number } | null;
};
export type DoreumiAvatarProps = {
  action?: string; expression?: string; active?: boolean; className?: string; onReady?: () => void;
  onStatusChange?: (status: DoreumiAvatarStatus) => void;
  facing?: DoreumiFacing;
  locomotionRate?: number;
  /** Chosen outfit; omitted means the base look. */
  outfit?: DoreumiLook;
  /** Items worn together and chosen colors (the shop). When given, it replaces `outfit`. */
  dress?: DoreumiDress;
  onMotionFrame?: DoreumiStageHandler;
  /** Keep the standing size and foot line through every motion; the canvas overflows the box instead. */
  stableFraming?: boolean;
  /** Preview only: leave room for wide accessories while turning the outfit. */
  /** 입은 아이템까지 틀에 담는다. "height" 는 위아래만 담고 양옆은 캔버스 여백에 그린다(사이트 도우미: 너무 작아지지 않게). */
  fitDress?: boolean | "height";
  /** Stay hidden and do not start the 3D runtime yet (the page-wide mascot waits for the page to settle). */
  hold?: boolean;
  /** Camera magnification in fitting-room previews; does not change the host size. */
  zoom?: number;
};

export const DoreumiAvatar = forwardRef<DoreumiAvatarHandle, DoreumiAvatarProps>(function DoreumiAvatar(
  { action = 'idle', expression = 'neutral', active = true, facing, locomotionRate = 1, outfit, dress, className, onReady, onStatusChange, onMotionFrame, stableFraming = false, fitDress = false, hold = false, zoom = 1 }, ref,
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const runtime = useRef<DoreumiRenderer | null>(null);
  const latest = useRef({ action, expression, active, facing, locomotionRate, outfit, dress, onReady, onStatusChange, onMotionFrame, zoom, stableFraming });
  latest.current = { action, expression, active, facing, locomotionRate, outfit, dress, onReady, onStatusChange, onMotionFrame, zoom, stableFraming };
  const [status, setStatus] = useState<DoreumiAvatarStatus>('loading');
  const [generation, setGeneration] = useState(0);
  useEffect(() => { latest.current.onStatusChange?.(status); }, [status]);
  useImperativeHandle(ref, () => ({
    setAction: name => runtime.current?.setAction(name),
    seek: (name, time) => runtime.current?.seek(name, time), play: () => runtime.current?.play(),
    inspect: () => runtime.current?.inspect() ?? null,
    setExpression: async value => { await runtime.current?.setExpression(value); },
    setFacing: value => runtime.current?.setFacing(value), setSkeletonVisible: value => runtime.current?.setSkeletonVisible(value),
    loadAction: async value => { await runtime.current?.loadAction(value); },
    setViewAngle: value => runtime.current?.setViewAngle(value), setViewTilt: (value, render) => runtime.current?.setViewTilt(value, render), setPlaybackRate: value => runtime.current?.setPlaybackRate(value),
    setSeason: value => runtime.current?.setSeason(value),
    setLocomotionRate: value => runtime.current?.setLocomotionRate(value),
    capture: () => runtime.current?.capture(),
    setTeacher: value => runtime.current?.setTeacher(value),
    pointAt: (ndc, side) => runtime.current?.pointAt(ndc, side),
    handScreen: () => runtime.current?.handScreen() ?? null,
    screenExtent: () => {
      const extent = runtime.current?.screenExtent() ?? null;
      if (!extent) return null;
      // 넓힌 캔버스(stableFraming)는 아바타 상자보다 양옆으로 STABLE.side 만큼 크다. 상자 기준 비율로 바꿔 돌려준다.
      const wide = latest.current.stableFraming ? STABLE.side : 0, scale = 1 + 2 * wide;
      return { left: extent.left * scale - wide, right: extent.right * scale - wide };
    },
  }), []);
  useEffect(() => {
    const element = canvas.current; if (!element || hold) return;
    const controller = new AbortController(); let renderer: DoreumiRenderer | undefined, intersecting = true;
    const observer = new IntersectionObserver(entries => { intersecting = entries[0]?.isIntersecting ?? true; renderer?.setVisible(intersecting); }, { rootMargin: '48px' });
    observer.observe(element);
    // 그래픽 연결(WebGL)이 끊겨도 바로 그림 도름이로 바꾸지 않는다. 안드로이드는 화면을 띄우는 사이 연결이 잠깐 끊겼다 돌아오는 일이 잦아
    // '얼굴에 도름이라고 적힌 그림'이 먼저 보였다가 3D 로 바뀌었다(2026-11-07 운영자 지시). 숨긴 채(loading) 기다리고, 돌아오지 않거나
    // 너무 자주 끊기면 그때 그림으로 바꾼다.
    let restoreWait: ReturnType<typeof setTimeout> | undefined;
    const lost = (event: Event) => {
      event.preventDefault(); controller.abort(); renderer?.setActive(false);
      clearTimeout(restoreWait);
      if (generation >= CONTEXT_RESTORES_MAX) { setStatus('fallback'); return; }
      setStatus('loading');
      restoreWait = setTimeout(() => setStatus('fallback'), CONTEXT_RESTORE_WAIT_MS);
    };
    const restored = () => { clearTimeout(restoreWait); if (generation < CONTEXT_RESTORES_MAX) setGeneration(value => value + 1); };
    element.addEventListener('webglcontextlost', lost); element.addEventListener('webglcontextrestored', restored);
    setStatus('loading');
    void fetchTwice(() => import('@/lib/doreumi/motion-runtime'), controller.signal).then(module => module.createDoreumiRenderer(element, controller.signal, frame => latest.current.onMotionFrame?.(frame), stableFraming ? module.DOREUMI_STABLE_FRAMING : undefined, fitDress)).then(async instance => {
      renderer = instance;
      if (controller.signal.aborted) { instance.dispose(); return; }
      runtime.current = instance;
      instance.setViewZoom(latest.current.zoom);
      instance.setAction(latest.current.action); if (latest.current.facing) instance.setFacing(latest.current.facing); instance.setActive(latest.current.active); instance.setVisible(intersecting);
      instance.setLocomotionRate(latest.current.locomotionRate);
      if (latest.current.dress) await instance.setDress(latest.current.dress);
      else if (latest.current.outfit) instance.setSeason(latest.current.outfit);
      await instance.setExpression(latest.current.expression);
      if (controller.signal.aborted) return;
      instance.renderFirstFrame();
      setStatus('ready'); latest.current.onReady?.();
    }).catch(error => {
      renderer?.dispose(); if (runtime.current === renderer) runtime.current = null;
      if (!controller.signal.aborted) { setStatus('fallback'); console.warn('Doreumi uses the approved static fallback.', error); }
    });
    return () => {
      controller.abort(); clearTimeout(restoreWait); observer.disconnect(); element.removeEventListener('webglcontextlost', lost); element.removeEventListener('webglcontextrestored', restored);
      renderer?.dispose(); if (runtime.current === renderer) runtime.current = null;
    };
  }, [generation, stableFraming, fitDress, hold]);
  useEffect(() => { runtime.current?.setAction(action); if (facing) runtime.current?.setFacing(facing); }, [action, facing]);
  useEffect(() => { void runtime.current?.setExpression(expression).catch(() => undefined); }, [expression]);
  useEffect(() => { runtime.current?.setActive(active); }, [active]);
  useEffect(() => { runtime.current?.setLocomotionRate(locomotionRate); }, [locomotionRate]);
  useEffect(() => { runtime.current?.setViewZoom(zoom); }, [zoom]);
  useEffect(() => { if (outfit && !latest.current.dress) runtime.current?.setSeason(outfit); }, [outfit]);
  const dressId = dress ? dressKey(dress) : '';
  // Keyed by content, so a new object with the same items does not reload anything.
  useEffect(() => { if (latest.current.dress) void runtime.current?.setDress(latest.current.dress); }, [dressId]);
  return (
    <div className={className} data-doreumi-avatar={status} aria-hidden="true" style={{ position: 'relative', width: '100%', height: '100%', minWidth: 0, pointerEvents: 'none' }}>
      {/* A real renderer/asset failure keeps the existing accessible host button usable. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {status === 'fallback' && <img src="/doreumi/fallback.webp" alt="" width={512} height={506} draggable={false} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', transform: `scale(${zoom})` }} />}
      <canvas ref={canvas} style={stableFraming ? { position: 'absolute', display: 'block', top: `${-STABLE.top * 100}%`, left: `${-STABLE.side * 100}%`, width: `${(1 + 2 * STABLE.side) * 100}%`, height: `${(1 + STABLE.top + STABLE.bottom) * 100}%`, maxWidth: 'none', opacity: status === 'ready' ? 1 : 0 } : { display: 'block', width: '100%', height: '100%', opacity: status === 'ready' ? 1 : 0 }} />
    </div>
  );
});
