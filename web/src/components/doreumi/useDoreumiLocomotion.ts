"use client";

import { doreumiMotionRest } from "@/lib/doreumi/motionRest";
import { watchVeil } from "@/lib/veilPause";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { applyStepFrame, clampPosition, finishStep, homeWall, homeX, importedStageFits, isWallDrop, restYAt, startExcursion, stepImportedStage, stepLocomotion, surfaceAt, wallInset, wallX, type ImportedStageState, type Ledge, type MotionBounds, type MotionState, type LocomotionPhase, type WallSide } from "./locomotion";
import type { LedgeStyle } from "@/lib/doreumi/motion-ledge";
import type { DoreumiStageFrame, DoreumiStageHandler } from "@/lib/doreumi/motion-travel";
import type { LibraryMotion } from "@/lib/doreumi/motion-library";
import { stepEnvironmentAnchor, type EnvironmentAnchor } from "@/lib/doreumi/motion-environment-anchor";

type Options = {
  elementRef: RefObject<HTMLElement | null>; enabled: boolean; stageEnabled?: boolean; occupiedBottom: number; resetKey: string; onDragStart?: () => void; reducedMotion?: boolean;
  /** 휴대폰 홈 바닥 줄의 턱(링크 묶음). 있으면 위치마다 바닥 높이가 다르고 넘을 때 턱 넘기 동작을 한다. */
  ledges?: readonly Ledge[];
  /** 휴대폰이면 놓은 자리와 상관없이 오른쪽 자기 자리로 돌아간다(2026-10-01). */
  phone?: boolean;
  /** 이 화면에서 늘 돌아갈 벽. 있으면 놓은 자리·화면 폭과 상관없이 이 벽이 자기 자리다(제작실 작업판은 왼쪽, 2026-10-06).
   *  왼쪽이면 공연 이동도 화면 왼쪽 절반 안에서만 해서 오른쪽 구석 단추를 가리지 않는다. 사라지면 고정 전에 쉬던 벽으로 돌아간다. */
  homeSide?: WallSide | null;
  /** 자판이 떠 보이는 화면이 줄었을 때 그 위로 따라 올라설지. 도름이 자기 대화창이 열려 있을 때만 켠다. 꺼져 있으면 원래 바닥(화면 아래)에 그대로 서고
   *  자판에 가려져도 둔다(2026-12-18 형 지시 "입력 할 때는 언제든 그냥 원래 있던 자리에 있고 … 키보드에 따라서 위로 올라가고 그렇게 하지 마"). */
  followKeyboard?: boolean;
  /** Visible avatar-box width at either wall; omitted keeps the original host geometry. */
  wallVisibleWidth?: number;
  /** 벽 끝에 비워 둘 폭(px). 데스크톱에서 우체통이 벽 끝에 서고 도름이는 그 안쪽에 쉰다(2026-10-30). */
  wallReserve?: number;
  /** 오른쪽 벽에서만 더 비워 둘 폭(px). 넓은 화면 오른쪽 아래 끝의 맨 위로 · 맨 아래로 단추 자리(2026-12-17). */
  wallReserveRight?: number;
  /** Phones keep the original floor position until a member deliberately pushes the body against a wall. */
  mobileWallDocking?: boolean;
  /** A surface such as messages temporarily requires the wall without overwriting the member's choice. */
  forceWallDock?: boolean;
  /** 벽 대신 쉬는 자리(상자 x, 쪽마다). 데스크톱 홈 바닥 줄 글자 사이. 다른 화면은 없어서 예전처럼 벽 끝까지 걸어간다(2026-10-28). */
  homeAnchors?: { left: number | null; right: number | null } | null;
  /** 넓은 화면에서 처음 설 벽. 없으면 왼쪽. */
  firstWideSide?: WallSide;
  /** CSS 가 쉬는 자리를 그리는 바닥(화면 아래에서 상자 바닥까지의 거리), 벽마다. 턱 위에서 쉬면 턱 높이, 아니면 null(줄 바닥). */
  restBottoms?: { left: number | null; right: number | null };
  /** 개발용 확인: 턱 넘기 방식을 고정한다(운영에서는 쓰지 않는다). */
  forcedStyle?: LedgeStyle | null;
};
/** 호스트가 그릴 동작: 달리는 방향, 턱 넘기 동작·방향, 나들이 중 잠깐 하는 동작. */
export type LocomotionMotion = { heading: WallSide; stepAction: string | null; stepFacing: WallSide | "front-left" | "front-right" | null; pauseAction: string | null };
const sameMotion = (a: LocomotionMotion, b: LocomotionMotion) => a.heading === b.heading && a.stepAction === b.stepAction && a.stepFacing === b.stepFacing && a.pauseAction === b.pauseAction;
/** 인라인 변수를 값이 바뀔 때만 쓴다. */
const writeVar = (node: HTMLElement, name: string, value: string) => { if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value); };
type Pointer = { id: number; target: HTMLElement; startX: number; startY: number; offsetX: number; offsetY: number; dragged: boolean };
/**
 * 휴대폰에서 사용자가 도름이를 끌어 놓은 벽(왼쪽·오른쪽)을 이 기기에 기억한다. 다음 방문·새로 고침에도 가장 최근에 놓은 쪽에 선다
 * (사용자 지시 2026-10-08 "사용자가 오른쪽으로 예컨대 옮겨놓으면 기록해뒀다가 계쏙 오른쪽에 뜨게해 가장 최근 설정에맞게").
 * 화면이 정한 벽(homeSide, 제작실 작업판)으로 간 것은 사용자의 선택이 아니라 기억하지 않는다. 저장이 막힌 브라우저는 이번 방문 동안만 따른다.
 */
const PHONE_SIDE_KEY = "dorms:doreumi-phone-side";
const PHONE_DOCK_KEY = "dorms:doreumi-phone-wall-docked";
function storedPhoneSide(): WallSide | null {
  try { const value = window.localStorage.getItem(PHONE_SIDE_KEY); return value === "left" || value === "right" ? value : null; } catch { return null; }
}
function rememberPhoneSide(side: WallSide) {
  try { window.localStorage.setItem(PHONE_SIDE_KEY, side); } catch { /* 저장이 막힌 브라우저는 이번 방문 동안만 기억한다 */ }
}
function storedWallDock(): boolean {
  try { return window.localStorage.getItem(PHONE_DOCK_KEY) === "true"; } catch { return false; }
}
function rememberWallDock(docked: boolean) {
  try { window.localStorage.setItem(PHONE_DOCK_KEY, String(docked)); } catch { /* Keep this visit's choice when storage is unavailable. */ }
}
export function useDoreumiLocomotion(options: Options) {
  const latest = useRef(options); latest.current = options;
  const [wallDocked, setWallDocked] = useState(() => typeof window !== "undefined" && storedWallDock());
  const wallDockedRef = useRef(wallDocked);
  const manualWallDock = useCallback(() => !!latest.current.phone && !!latest.current.mobileWallDocking && wallDockedRef.current, []);
  // 처음 그릴 벽: 휴대폰은 사용자가 마지막으로 놓은 벽(없으면 왼쪽), 넓은 화면도 왼쪽(2026-10-28 형 지시 "도름이는 기본 왼쪽에 있게하자 데스크톱에서",
  // 홈 오른쪽 아래 숙제 칸의 예습 화살표를 가리지 않게). 화면이 정한 벽(homeSide, 제작실)은 아래 효과가 지금 벽에서 그 벽으로 달려가게 맡는다.
  const [firstSide] = useState<WallSide>(() => options.phone ? (typeof window !== "undefined" ? storedPhoneSide() : null) ?? "left" : options.firstWideSide ?? "left");
  const [phase, setPhase] = useState<LocomotionPhase>("idle"), [side, setSide] = useState<WallSide>(firstSide);
  // 쉬는 벽: 가만히 선 순간과 무대 걷기가 끝난 순간에만 바뀐다. 걷는 동안 매 순간의 쪽(side)을 따르는 화면 장치
  // (맨 위로 단추 자리)가 화면 가운데를 지날 때마다 좌우로 튀지 않게 한다(2026-10-07 검토 F6·N1).
  const [restSide, setRestSide] = useState<WallSide>(firstSide);
  const [atRestSide, setAtRestSide] = useState(true);
  const [motion, setMotion] = useState<LocomotionMotion>({ heading: "right", stepAction: null, stepFacing: null, pauseAction: null });
  const publishedMotion = useRef<LocomotionMotion>({ heading: "right", stepAction: null, stepFacing: null, pauseAction: null });
  /** 끼어들기(대화·창·버거 메뉴)로 나들이·넘기가 멈췄다: 다시 움직일 수 있게 되면 자기 자리로 돌아간다. */
  const returnPending = useRef(false), lastResetKey = useRef(options.resetKey);
  const state = useRef<MotionState>({ x: 0, y: 0, vy: 0, elapsed: 0, phase: "idle", side: firstSide });
  const published = useRef({ phase: "idle" as LocomotionPhase, side: firstSide });
  /** homeSide 로 벽을 옮기기 전에 쉬던 벽. homeSide 가 사라지면 이리로 돌아간다. */
  const sideBeforeHome = useRef<WallSide | null>(null);
  const pointer = useRef<Pointer | null>(null), frame = useRef<number | null>(null), last = useRef(0), suppress = useRef(false);
  const stage = useRef<ImportedStageState | null>(null), positioned = useRef(false);
  const cancelledStage = useRef<{ action: string; yaw: number } | null>(null);
  const environmentAnchor = useRef<EnvironmentAnchor | null>(null);
  /** A mouse resting on Doreumi while it runs home freezes the run in place (user direction 2026-09-26). */
  const held = useRef(false);
  /** 움직이는 동안 몸 상자 크기는 그대로다. 매 프레임 getBoundingClientRect 로 다시 재면 방금 쓴 위치 때문에 레이아웃을 강제로 다시 계산한다(#47 휴대폰 끊김).
   *  그래서 움직임을 시작할 때 한 번 재 두고 프레임 안에서는 그 값을 쓴다(reuse). 창 크기가 바뀌면 다시 잰다. */
  const boxSize = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => { const drop = () => { boxSize.current = null; }; window.addEventListener("resize", drop); return () => window.removeEventListener("resize", drop); }, []);
  const bounds = useCallback((reuse = false): MotionBounds => {
    let size = reuse ? boxSize.current : null;
    if (!size) {
      const rect = latest.current.elementRef.current?.getBoundingClientRect();
      size = { width: rect?.width || 116, height: rect?.height || 98 };
      boxSize.current = size;
    }
    const view = window.visualViewport;
    // 자판(보이는 화면이 창보다 120px 넘게 낮음)이 떠 있고 자판을 따라가지 않으면 창 높이를 바닥으로 쓴다. 판정은 DoreumiHost read() 의 keyboard 와 같다.
    const keyboardUp = !!view && window.innerHeight - view.height > 120;
    const viewportHeight = !view || (keyboardUp && !latest.current.followKeyboard) ? window.innerHeight : view.height + view.offsetTop;
    const floorHome = latest.current.phone && latest.current.mobileWallDocking && !wallDockedRef.current && !latest.current.forceWallDock;
    return { width: size.width, height: size.height, viewportWidth: window.innerWidth, viewportHeight, occupiedBottom: latest.current.occupiedBottom, ledges: latest.current.ledges, wallVisibleWidth: latest.current.wallVisibleWidth, wallReserve: latest.current.wallReserve, wallReserveRight: latest.current.wallReserveRight, homeVisibleWidth: floorHome ? size.width - wallInset(size.width) : undefined, homeAnchors: latest.current.homeAnchors ?? undefined };
  }, []);
  /** 놓았을 때·공연 뒤 돌아갈 벽: 화면이 정한 벽(homeSide)이 먼저, 없으면 가까운 벽(휴대폰도 같다, 2026-10-07). */
  const homeOf = useCallback((x: number, b: MotionBounds): WallSide => latest.current.homeSide ?? homeWall(x, b, latest.current.phone), []);
  /** 공연 이동이 쓰는 바닥 범위. 왼쪽이 자기 자리인 화면은 왼쪽 절반으로 좁힌다. 지금 서 있는 자리(x)는 늘 범위 안이다(순간 이동 없음). */
  const stageBoundsOf = useCallback((b: MotionBounds, x: number): MotionBounds => latest.current.homeSide === "left" ? { ...b, viewportWidth: Math.min(b.viewportWidth, Math.max(b.viewportWidth / 2, x + b.width)) } : b, []);
  const paint = useCallback(() => {
    const node = latest.current.elementRef.current;
    if (!node) return;
    // 매 장 부르는 자리다. 값이 그대로면 쓰지 않는다: 같은 값을 다시 써도 속성 감시 장치(부록 판 바닥 재기 등)가 깨어난다.
    writeVar(node, "--doreumi-drag-x", `${state.current.x}px`);
    writeVar(node, "--doreumi-drag-y", `${state.current.y}px`);
    if (node.dataset.locomotion !== state.current.phase) node.dataset.locomotion = state.current.phase;
    setAtRestSide(state.current.phase === "idle" && !positioned.current && !stage.current);
    const squash = state.current.phase === "stepping" ? state.current.squash : null;
    if (squash) { writeVar(node, "--doreumi-squash-x", squash[0].toFixed(3)); writeVar(node, "--doreumi-squash-y", squash[1].toFixed(3)); }
    else { node.style.removeProperty("--doreumi-squash-x"); node.style.removeProperty("--doreumi-squash-y"); }
    // 턱 위에 멈춰 선 채(나들이가 끼어들기로 멈춤) 쉬면 CSS 의 쉬는 자리 바닥을 턱 높이만큼 올린다.
    // 쉬는 자리 바닥(CSS)과 지금 자리 바닥의 차이. 턱 위면 올리고, 턱 사이 낮은 바닥이면 내린다(음수).
    // 매 프레임 레이아웃을 읽지 않게, 자리를 잡고 멈춰 선 경우에만 잰다.
    let lift = 0;
    if (state.current.phase === "idle" && positioned.current && latest.current.ledges?.length) {
      const b = bounds(true), restBottom = latest.current.restBottoms?.[state.current.side];
      const rest = restBottom !== null && restBottom !== undefined ? b.viewportHeight - restBottom : surfaceAt(-1e6, { ...b, ledges: [] });
      lift = rest - surfaceAt(state.current.x + b.width / 2, b);
    }
    if (Math.abs(lift) > .5) writeVar(node, "--doreumi-ledge-lift", `${Math.round(lift)}px`); else node.style.removeProperty("--doreumi-ledge-lift");
    if (published.current.phase !== state.current.phase) setPhase(state.current.phase);
    if (published.current.side !== state.current.side) setSide(state.current.side);
    published.current = { phase: state.current.phase, side: state.current.side };
    const current = state.current, plan = current.step?.plan;
    const nextMotion: LocomotionMotion = {
      heading: current.heading ?? current.side,
      stepAction: current.phase === "stepping" && plan ? plan.motion.action : null,
      // 점프는 진행 방향으로 반쯤 돌아 팔을 번쩍 드는 모습이 보이게, 나머지 넘기는 옆모습.
      stepFacing: current.phase === "stepping" && plan ? plan.motion.jump ? (plan.dir > 0 ? "front-right" : "front-left") : (plan.dir > 0 ? "right" : "left") : null,
      pauseAction: current.phase === "pausing" ? current.excursion?.pauseAction ?? null : null,
    };
    if (!sameMotion(publishedMotion.current, nextMotion)) { publishedMotion.current = nextMotion; setMotion(nextMotion); }
  }, [bounds]);
  const canPlayMotion = useCallback((motion: LibraryMotion) => {
    if (!motion.travel) return true;
    if (manualWallDock()) return false;
    const node = latest.current.elementRef.current, canvas = node?.querySelector('canvas');
    if (!node || !canvas) return false;
    // Measure the avatar box, not the canvas: with stable framing the canvas overflows the box, and the
    // camera keeps the standing scale (box height / 2.68) for every motion.
    const rect = (canvas.parentElement ?? canvas).getBoundingClientRect();
    const halfHeight = Math.max(motion.frame?.halfHeight ?? 1.34, (motion.frame?.halfHeight ?? 1.34) / Math.max(.1, rect.width / rect.height));
    // Use the larger scale while the camera blends from its resting frame.
    const pixelsPerUnit = rect.height / (2 * Math.min(1.34, halfHeight));
    const left = node.getBoundingClientRect().left;
    return importedStageFits(motion.travel, left, stageBoundsOf(bounds(), left), pixelsPerUnit);
  }, [bounds, manualWallDock, stageBoundsOf]);
  const releaseCapture = useCallback(() => {
    const held = pointer.current; pointer.current = null;
    if (held?.target.hasPointerCapture(held.id)) held.target.releasePointerCapture(held.id);
  }, []);
  const stopStage = useCallback(() => {
    if (stage.current) cancelledStage.current = { action: stage.current.action, yaw: stage.current.yaw };
    stage.current = null;
    latest.current.elementRef.current?.removeAttribute("data-stage-moving");
    setRestSide(state.current.side);
  }, []);
  const suspended = useRef(false), veiled = useRef(false);
  const onMotionFrame = useCallback<DoreumiStageHandler>((sample: DoreumiStageFrame) => {
    const node = latest.current.elementRef.current;
    if (!node || suspended.current) return;
    if (state.current.phase === "stepping") {
      // 턱 넘기: 그 동작의 재생 시계로 자리를 정한다(프레임이 밀리거나 동작을 늦게 불러와도 어긋나지 않는다).
      if (!sample.paused) { state.current = applyStepFrame(state.current, sample.action, sample.time, sample.pixelsPerUnit, bounds(true)); paint(); }
      return;
    }
    if (cancelledStage.current && cancelledStage.current.action !== sample.action) cancelledStage.current = null;
    if (cancelledStage.current?.action === sample.action) return { yaw: cancelledStage.current.yaw, stop: true };
    // Runs on every drawn frame: read the cached query (no matchMedia per frame).
    // 시스템 '움직임 줄이기'로는 멈추지 않는다(2026-10-07). 부르는 쪽이 명시로 줄일 때만 줄인다.
    const reduced = latest.current.reducedMotion ?? doreumiMotionRest();
    if (sample.fixedEnvironment) {
      const rect = node.getBoundingClientRect();
      environmentAnchor.current = stepEnvironmentAnchor(environmentAnchor.current, sample.action, rect.left, rect.top,
        latest.current.enabled && latest.current.stageEnabled !== false && !manualWallDock() && !reduced && !pointer.current && state.current.phase === "idle");
      if (stage.current) setRestSide(state.current.side);
      stage.current = null; node.removeAttribute("data-stage-moving");
      return environmentAnchor.current?.cancelled ? { yaw: 0, stop: true } : undefined;
    }
    environmentAnchor.current = null;
    if (!latest.current.enabled || latest.current.stageEnabled === false || manualWallDock() || reduced || pointer.current || state.current.phase !== "idle") { const activeStage = stage.current; stopStage(); return activeStage ? { yaw: activeStage.yaw, stop: true } : undefined; }
    if (!sample.travel || !sample.action.startsWith("meshy:")) { if (stage.current) setRestSide(state.current.side); stage.current = null; node.removeAttribute("data-stage-moving"); return; }
    // Refresh at motion entry; its subsequent frames keep the same body box.
    // Re-reading after a position write forces the entire mobile page to lay out.
    const from = positioned.current ? state.current.x : node.getBoundingClientRect().left;
    const stageBounds = stageBoundsOf(bounds(stage.current?.action === sample.action), stage.current?.action === sample.action ? stage.current.originX : from);
    const result = stepImportedStage(stage.current, sample, stageBounds, from);
    stage.current = result.state;
    if (result.state && !sample.paused) {
      if (!positioned.current) setAtRestSide(false);
      state.current.x = result.state.x; positioned.current = true;
      writeVar(node, "--doreumi-rest-x", `${result.state.x}px`);
      if (result.state.blocked) node.removeAttribute("data-stage-moving"); else if (node.dataset.stageMoving !== sample.action) node.dataset.stageMoving = sample.action;
      const nextSide = homeOf(result.state.x, stageBounds); state.current.side = nextSide;
      if (published.current.side !== nextSide) { published.current.side = nextSide; setSide(nextSide); }
    }
    return result.decision;
  }, [bounds, homeOf, manualWallDock, paint, stageBoundsOf, stopStage]);
  const reset = useCallback((markReturn = true) => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null; held.current = false; releaseCapture(); stopStage();
    const b = bounds(), away = state.current.phase !== "idle" && state.current.phase !== "dragged" && Boolean(state.current.excursion || state.current.step || state.current.pendingStep);
    if (state.current.phase === "stepping") state.current = finishStep(state.current, b, false);
    if (away && markReturn && b.ledges?.length) {
      // 나들이·넘기 도중 멈췄다: 그 자리(턱 위면 턱 위)에 서 있다가, 다시 움직일 수 있게 되면 자기 자리로 돌아간다.
      returnPending.current = true; positioned.current = true;
      state.current = { ...state.current, y: restYAt(state.current.x, b) };
      latest.current.elementRef.current?.style.setProperty("--doreumi-rest-x", `${state.current.x}px`);
    }
    state.current = { ...state.current, phase: "idle", vy: 0, elapsed: 0, step: null, pendingStep: null, excursion: null, targetX: null, heading: undefined }; paint();
  }, [bounds, paint, releaseCapture, stopStage]);
  const animate = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    last.current = performance.now();
    bounds(); // 움직임을 시작할 때 몸 상자를 한 번 잰다(프레임 안에서는 다시 재지 않는다).
    const tick = (time: number) => {
      frame.current = null;
      if (veiled.current) return; // 흐린 창 뒤: 그 자리에 선다. 창이 닫히면 아래 watchVeil 이 이어 가게 한다.
      // 시스템 '움직임 줄이기'여도 달리기·턱 넘기·나들이를 그대로 한다(2026-10-07 "뛰는거나 그런거가 안되는 경우").
      const reduced = latest.current.reducedMotion ?? doreumiMotionRest();
      if (!suspended.current && !(held.current && state.current.phase === "running")) state.current = stepLocomotion(state.current, time - last.current, bounds(true), reduced, { forcedStyle: latest.current.forcedStyle });
      if (state.current.phase === "idle") { positioned.current = false; latest.current.elementRef.current?.style.removeProperty("--doreumi-rest-x"); }
      last.current = time; paint();
      if (state.current.phase !== "idle") frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }, [bounds, paint]);
  useEffect(() => watchVeil(() => latest.current.elementRef.current, (behind) => {
    veiled.current = behind;
    if (!behind && frame.current === null && state.current.phase !== "idle" && state.current.phase !== "dragged") animate();
  }), [animate]);
  const finish = useCallback((rememberPlacement = false) => {
    const held = pointer.current;
    if (!held) return;
    releaseCapture();
    if (!held.dragged) { reset(); return; }
    suppress.current = true;
    // Let go near the floor and Doreumi still hops up a little and lands, so every drop reads as
    // fall → landing → run instead of sliding off in whatever pose it was held (user direction 2026-09-26).
    let b = bounds();
    const landing = homeOf(state.current.x, b);
    // 휴대폰에서 사용자가 직접 놓은 쪽은 기억해 다음에도 그쪽에 선다(화면이 벽을 정한 곳은 제외).
    // 홈처럼 화면이 벽을 정한 곳(homeSide)에서도 벽에 붙여 빼꼼 두기 · 꺼내기는 사용자의 선택이라 그대로 기억한다. 어느 쪽 벽인지만 기억하지 않는다.
    if (rememberPlacement && latest.current.phone) {
      if (!latest.current.homeSide) rememberPhoneSide(landing);
      if (latest.current.mobileWallDocking && !latest.current.forceWallDock) {
        const docked = isWallDrop(state.current.x, b);
        wallDockedRef.current = docked; setWallDocked(docked); rememberWallDock(docked);
        b = bounds(true);
      }
    }
    const gap = restYAt(state.current.x, b) - state.current.y;
    state.current = { ...state.current, phase: "falling", vy: gap < 56 ? -520 : 0, elapsed: 0, side: landing, targetX: null, heading: undefined, excursion: null, step: null, pendingStep: null };
    returnPending.current = false;
    paint(); animate();
  }, [animate, bounds, homeOf, paint, releaseCapture, reset]);
  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!latest.current.enabled || !event.isPrimary || event.button !== 0 || pointer.current) return;
    const rect = latest.current.elementRef.current?.getBoundingClientRect();
    if (!rect) return;
    // A new intentional interaction must not inherit the previous drag's click guard.
    suppress.current = false;
    stopStage();
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null; }
    state.current = { ...state.current, x: rect.left, y: rect.top, vy: 0 };
    pointer.current = { id: event.pointerId, target: event.currentTarget, startX: event.clientX, startY: event.clientY, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top, dragged: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }, [stopStage]);
  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const held = pointer.current;
    if (!held || event.pointerId !== held.id) return;
    if (event.buttons === 0) { finish(); return; }
    if (!held.dragged) {
      if (Math.hypot(event.clientX - held.startX, event.clientY - held.startY) < 6) return;
      held.dragged = true; suppress.current = true; latest.current.onDragStart?.();
      positioned.current = false; latest.current.elementRef.current?.style.removeProperty("--doreumi-rest-x");
    }
    event.preventDefault();
    state.current = { ...state.current, ...clampPosition(event.clientX - held.offsetX, event.clientY - held.offsetY, bounds()), phase: "dragged" };
    paint();
  }, [bounds, finish, paint]);
  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => { if (event.pointerId === pointer.current?.id) finish(true); }, [finish]);
  const onPointerEnd = useCallback((event: ReactPointerEvent<HTMLElement>) => { if (event.pointerId === pointer.current?.id) finish(); }, [finish]);
  const suspend = useCallback((value: boolean) => { suspended.current = value; }, []);
  const hold = useCallback((value: boolean) => { held.current = value; }, []);
  /** Stop wherever Doreumi is now and treat that spot as its resting place (the chat then runs it on from here). */
  const settleHere = useCallback(() => {
    if (state.current.phase === "idle") return;
    // 나들이·넘기 도중이면 그 자리에 붙박지 않고 끼어들기로 처리한다(대화창을 닫으면 자기 자리로 돌아간다).
    if (latest.current.ledges?.length && (state.current.excursion || state.current.step || state.current.pendingStep)) { reset(); return; }
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null; held.current = false;
    latest.current.elementRef.current?.style.setProperty("--doreumi-rest-x", `${state.current.x}px`); positioned.current = true;
    state.current = { ...state.current, phase: "idle", vy: 0, elapsed: 0 }; paint();
  }, [paint, reset]);
  const consumeClick = useCallback(() => { if (!suppress.current) return false; suppress.current = false; return true; }, []);
  /** 쉬던 자리 표시를 잊는다. 대화창 안의 링크로 화면을 옮겨 대화창이 닫힐 때 옛 자리 대신 자기 자리(벽)로 달려가게 한다(#83). */
  const forgetRest = useCallback(() => {
    if (state.current.phase !== "idle") return;
    returnPending.current = false; positioned.current = false;
    latest.current.elementRef.current?.style.removeProperty("--doreumi-rest-x");
    // 턱 위에 서 있던 높이(--doreumi-ledge-lift)도 함께 지운다(다시 그려야 지워진다, 재검증 N2).
    paint();
  }, [paint]);
  /** Cancel travel on a quiet surface and restore the previously resting wall, without changing the saved preference. */
  const dockAtRestSide = useCallback(() => {
    const side = restSide;
    reset(false);
    returnPending.current = false; positioned.current = false;
    latest.current.elementRef.current?.style.removeProperty("--doreumi-rest-x");
    // 데스크톱 홈 바닥 줄 자리가 있으면 거기, 없으면 예전처럼 벽.
    const b = bounds(), anchor = b.homeAnchors?.[side], x = typeof anchor === "number" ? homeX(side, b) : wallX(side, b);
    state.current = { ...state.current, side, x, y: restYAt(x, b) };
    setRestSide(side);
    paint();
  }, [restSide, reset, bounds, paint]);
  /** 휴대폰 홈 바닥 줄에서 가끔 턱 위로 올라가 놀다 내려온다(사용자 결정 2026-10-01). 시작하면 true. */
  /**
   * 끼어들기(대화창·다른 앱·메뉴)로 나들이·넘기가 멈췄으면, 다시 자유로워졌을 때 자기 자리로 돌아간다(턱 넘기 포함).
   * 이 판단은 여기 한 곳에서만 한다. 대화창이 열려 있거나(stageEnabled=false) 끌고 있으면 기다린다.
   */
  const resumeHome = useCallback(() => {
    if (!returnPending.current || !latest.current.enabled || latest.current.stageEnabled === false || pointer.current || frame.current !== null) return false;
    returnPending.current = false;
    const b = bounds(), side: WallSide = latest.current.homeSide ?? state.current.side;
    positioned.current = false; latest.current.elementRef.current?.style.removeProperty("--doreumi-rest-x");
    const onLedge = b.ledges?.some(ledge => state.current.x + b.width / 2 >= ledge.left && state.current.x + b.width / 2 <= ledge.right);
    if (!onLedge && Math.abs(state.current.x - homeX(side, b)) <= 1) { state.current = { ...state.current, side }; paint(); return false; }
    state.current = { ...state.current, y: restYAt(state.current.x, b), side, phase: "running", elapsed: 0 };
    paint(); animate();
    return true;
  }, [animate, bounds, paint]);
  /** 대화창이 탭 아닌 길(키보드·추천 열기·뒤로 가기 복원)로 열려도 나들이·넘기를 멈춘다. */
  const interrupt = useCallback(() => {
    const current = state.current;
    if (current.phase !== "idle" && current.phase !== "dragged" && (current.excursion || current.step || current.pendingStep)) reset();
  }, [reset]);
  const excursion = useCallback(() => {
    if (returnPending.current) return resumeHome();
    if (!latest.current.enabled || latest.current.stageEnabled === false || manualWallDock() || pointer.current || frame.current !== null) return false;
    const reduced = latest.current.reducedMotion ?? doreumiMotionRest();
    if (reduced) return false;
    const node = latest.current.elementRef.current, b = bounds();
    if (!node || !b.ledges?.length) return false;
    const rect = node.getBoundingClientRect();
    const from = positioned.current ? state.current.x : rect.left;
    const next = startExcursion({ ...state.current, x: from, y: restYAt(from, b), side: homeOf(from, b) }, b);
    if (!next) return false;
    stopStage(); positioned.current = false; node.style.removeProperty("--doreumi-rest-x");
    state.current = next; paint(); animate();
    return true;
  }, [animate, bounds, homeOf, manualWallDock, paint, resumeHome, stopStage]);
  useEffect(() => {
    const keyChanged = lastResetKey.current !== options.resetKey;
    lastResetKey.current = options.resetKey;
    if (keyChanged) {
      // 다른 화면으로 옮겼다: 옛 화면의 나들이 자리를 이어 가지 않고 자기 자리로 돌아간다.
      // 먼저 자리 표시를 지운 뒤 다시 그린다(그 반대면 옛 화면 턱 높이만큼 떠 있게 된다).
      // 쉬던 자리가 벽이 아니었으면 그 자리에서 달려서 돌아간다. 자리 표시만 지우면 쉬는 자리로 순간 이동하거나
      // (예전에는 CSS 전환 때문에) 미끄러져 돌아갔다(2026-10-03 #83 "슬라이드되면서 원위치로").
      const node = latest.current.elementRef.current, from = node?.getBoundingClientRect();
      const before = state.current.phase;
      const away = positioned.current || before !== "idle";
      returnPending.current = false;
      // 끌고 있던 중이면 끌기를 그대로 잇는다. 놓으면 finish() 가 새 화면 기준으로 떨어뜨리고 달려 보낸다(검증 F3).
      if (pointer.current) { positioned.current = false; node?.style.removeProperty("--doreumi-rest-x"); return; }
      const b = bounds(), x = from ? clampPosition(from.left, 0, b).x : state.current.x;
      // 대화창이 열려 있거나 대화창 쪽으로 달려가는 중이면(stageEnabled=false) 지금 자리를 쉬는 자리로 잡아 두고,
      // 자유로워지면 resumeHome 이 달려서 데려간다. 여기서 바로 달리면 대화창 쪽 달리기와 겹친다(검증 F1).
      // 자리 표시를 지워 버리면 데스크톱(열린 상태에서도 쉬는 자리가 left 를 정한다)은 벽으로 순간 이동한다(재검증 N1).
      if (latest.current.stageEnabled === false) {
        reset(false);
        if (from && away) {
          state.current = { ...state.current, x, y: restYAt(x, { ...b, ledges: [] }) };
          positioned.current = true; returnPending.current = true;
          node?.style.setProperty("--doreumi-rest-x", `${x}px`);
        } else { positioned.current = false; node?.style.removeProperty("--doreumi-rest-x"); }
        paint();
        return;
      }
      positioned.current = false;
      node?.style.removeProperty("--doreumi-rest-x");
      reset(false);
      const reduced = latest.current.reducedMotion ?? doreumiMotionRest();
      if (from && away && !reduced && latest.current.enabled) {
        // 새 화면의 턱(바닥 줄 링크 묶음)은 다시 재기 전에는 넘겨받지 않는다(DoreumiHost 가 화면별로 거른다). 첫 자리도 턱 없이 잡는다(검증 F4).
        const side: WallSide = homeOf(from.left, b);
        if (before === "falling" || before === "stepping") {
          // 공중에 있던 도름이는 바닥으로 순간 이동하지 않고 그 높이에서 떨어진 뒤 달려간다(검증 F3).
          state.current = { ...state.current, ...clampPosition(from.left, from.top, b), vy: 0, side, phase: "falling", elapsed: 0, targetX: null, heading: undefined };
          paint(); animate();
        } else if (Math.abs(x - homeX(side, b)) > 1) {
          state.current = { ...state.current, x, y: restYAt(x, { ...b, ledges: [] }), vy: 0, side, phase: "running", elapsed: 0, targetX: null, heading: undefined };
          paint(); animate();
        }
      }
      return;
    }
    reset();
    resumeHome();
  }, [options.enabled, options.resetKey, reset, resumeHome, animate, bounds, homeOf, paint]);
  // 화면이 자기 자리 벽을 정하거나(제작실 작업판 = 왼쪽) 그 화면을 떠나면 그 벽으로 달려간다. 순간 이동하지 않는다.
  useEffect(() => {
    const want = options.homeSide ?? sideBeforeHome.current;
    if (options.homeSide) sideBeforeHome.current ??= state.current.side; else sideBeforeHome.current = null;
    if (!want || (state.current.side === want && published.current.side === want) || pointer.current) return;
    const node = latest.current.elementRef.current;
    // 쉬는 중이면 지금 서 있는 자리(벽이면 CSS 가 그린 자리)에서 출발한다. 달리는 중이면 목적지 벽만 바꾼다.
    if (node && state.current.phase === "idle" && !positioned.current) state.current = { ...state.current, x: node.getBoundingClientRect().left };
    state.current = { ...state.current, side: want };
    if (state.current.phase !== "idle") return;
    // 도름이가 멈춰 있는 화면(제작실은 늘 글쓰기 중이라 enabled=false)에서는 달릴 수 없으니 그 벽에 바로 선다.
    // 이렇게 그리지 않으면 내부 벽만 왼쪽이고 화면에는 오른쪽에 남는다(2026-10-06 실측).
    if (!latest.current.enabled) { positioned.current = false; node?.style.removeProperty("--doreumi-rest-x"); paint(); return; }
    // 대화창이 열려 있으면 기다렸다가 자유로워질 때 resumeHome 이 데려간다.
    returnPending.current = true;
    resumeHome();
  }, [options.homeSide, options.enabled, paint, resumeHome]);
  // 홈 바닥 줄 쉬는 자리(homeAnchors)가 생기거나 사라지면(홈 ↔ 다른 화면) 서 있던 자리에서 새 자리로 걸어간다. 순간 이동하지 않는다(2026-10-28).
  // CSS 가 새 자리를 그리기 전에(레이아웃 효과) 지금 자리를 rest-x 로 붙잡아 두고, 그다음 resumeHome 이 달리게 한다.
  const anchorKey = options.homeAnchors ? `${options.homeAnchors.left},${options.homeAnchors.right}` : "";
  const prevAnchors = useRef(options.homeAnchors ?? null);
  // 처음 열 때(홈으로 바로 들어온 경우)는 걸어오지 않고 처음부터 그 자리에 서 있다(2026-10-28 형 지시 "처음에 홈화면 들어오면 우측끝에서 걸어가지말고
  // 그냥 처음부터 도름스 약속 옆에 서있어"). 첫 측정은 화면이 자리 잡은 뒤라 몇 초 걸리므로 시작 뒤 6초 안에 처음 생긴 자리는 바로 세운다.
  const mountedAt = useRef(typeof performance !== "undefined" ? performance.now() : 0);
  const firstAnchors = useRef(true);
  useLayoutEffect(() => {
    const before = prevAnchors.current; prevAnchors.current = latest.current.homeAnchors ?? null;
    const opening = firstAnchors.current && !before && !!latest.current.homeAnchors && performance.now() - mountedAt.current < 6000;
    if (latest.current.homeAnchors) firstAnchors.current = false;
    if (opening) return; // CSS 가 새 자리(--doreumi-anchor-*)에 바로 그린다.
    const node = latest.current.elementRef.current;
    if (!node) return;
    // 다른 화면에서 홈으로 오면(쉬는 자리가 새로 생김) 어디서 왔든 끝에서 걸어오지 않고 곧바로 홈 가운데 자리에 선다(2026-10-31 형 지시
    // "도름이 다른 페이지에 있따가 홈에서 오거나 어디서 오던지 끝에서 걸어오지 말고 그냥 가운데로 자동으로 가게해 홈에서는").
    // 달리던 중이면 멈추고, 붙들어 둔 자리(--doreumi-rest-x)를 지우면 CSS 가 새 자리(--doreumi-anchor-*)에 바로 그린다.
    // 끌고 있는 중(pointer)은 손에 맡긴다. 홈 안에서 자리가 바뀌는 것(창 크기)과 홈을 떠나 벽으로 가는 것은 예전처럼 걸어간다.
    if (!before && latest.current.homeAnchors && !pointer.current) {
      if (state.current.phase !== "idle" || frame.current !== null) reset(false);
      node.style.removeProperty("--doreumi-rest-x");
      positioned.current = false; returnPending.current = false;
      const b = bounds(), x = homeX(state.current.side, b);
      state.current = { ...state.current, x, y: restYAt(x, b) };
      paint();
      return;
    }
    // 홈을 떠나면(쉬는 자리가 사라짐) 홈 가운데에서 벽까지 걸어가지 않고 곧바로 오른쪽 벽에 선다(2026-12-05 형 지시
    // "게시판 같은데로 이동하면 우측에 있어야 하는데 홈에있떤 가운데에서 걸어서 이동하네 자동으로 우측으로가게하고").
    // 화면이 정한 벽(homeSide, 제작실 = 왼쪽)이 있으면 그 벽. 끌어 옮긴 뒤 가까운 벽으로 걸어가는 것은 finish() 가 그대로 한다.
    if (before && !latest.current.homeAnchors && !pointer.current) {
      if (state.current.phase !== "idle" || frame.current !== null) reset(false);
      node.style.removeProperty("--doreumi-rest-x");
      positioned.current = false; returnPending.current = false;
      const b = bounds(), side: WallSide = latest.current.homeSide ?? "right", x = wallX(side, b);
      state.current = { ...state.current, side, x, y: restYAt(x, b) };
      setRestSide(side);
      paint();
      return;
    }
    if (pointer.current || state.current.phase !== "idle" || positioned.current) return;
    const b = bounds(), side = state.current.side;
    // 대화창을 닫으며 화면을 옮길 때 붙들어 둔 자리(DoreumiHost closeForNavigation)가 있으면 거기서 출발한다.
    const pinned = Number.parseFloat(node.style.getPropertyValue("--doreumi-rest-x"));
    const fromX = Number.isFinite(pinned) ? pinned : homeX(side, { ...b, homeAnchors: before ?? undefined }), toX = homeX(side, b);
    if (Math.abs(fromX - toX) <= 1) return;
    if (!latest.current.enabled) return; // 움직일 수 없는 화면은 CSS 가 새 자리에 바로 그린다.
    state.current = { ...state.current, x: fromX, y: restYAt(fromX, b) };
    positioned.current = true; node.style.setProperty("--doreumi-rest-x", `${fromX}px`);
    returnPending.current = true;
    resumeHome();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 앵커 값이 바뀔 때만 돈다(나머지는 ref 로 읽는다)
  }, [anchorKey]);
  // 대화창을 닫고 제자리로 돌아오면(stageEnabled 가 다시 켜짐) 멈춰 있던 귀가를 잇는다.
  useEffect(() => { if (options.stageEnabled !== false) resumeHome(); }, [options.stageEnabled, resumeHome]);
  // 넓은 창에서 왼쪽에 쉬던 도름이가 창이 좁아져 턱(링크 묶음) 위에 놓이면 자기 자리로 간다.
  const ledgeKey = options.ledges?.map(ledge => `${ledge.left},${ledge.right},${ledge.top}`).join("|") ?? "";
  useEffect(() => {
    if (!ledgeKey || state.current.phase !== "idle" || pointer.current || frame.current !== null) return;
    const node = latest.current.elementRef.current;
    if (!node) return;
    const b = bounds(), x = positioned.current ? state.current.x : node.getBoundingClientRect().left, center = x + b.width / 2;
    if (!b.ledges?.some(ledge => center >= ledge.left && center <= ledge.right)) return;
    returnPending.current = true; state.current = { ...state.current, x };
    resumeHome();
  }, [ledgeKey, bounds, resumeHome]);
  // 오른쪽 아래 단추 자리가 생기거나 없어지면(스크롤이 생기는 화면으로 옮김 등) 오른쪽 벽에 쉬던 도름이가 새 자리로 걸어간다.
  // 아직 자리를 잡지 않았으면 CSS 가 --doreumi-wall-reserve-right 로 바로 그린다.
  const reserveRight = Math.round(options.wallReserveRight ?? 0);
  useEffect(() => {
    if (state.current.phase !== "idle" || pointer.current || frame.current !== null || !positioned.current) return;
    if ((latest.current.homeSide ?? state.current.side) !== "right") return;
    returnPending.current = true;
    resumeHome();
  }, [reserveRight, resumeHome]);
  useEffect(() => { if (options.stageEnabled === false) stopStage(); }, [options.stageEnabled, stopStage]);
  useEffect(() => {
    if (state.current.phase !== "idle") {
      state.current = { ...state.current, ...clampPosition(state.current.x, state.current.y, bounds()) };
      paint();
    }
  }, [options.occupiedBottom, bounds, paint]);
  useEffect(() => {
    const resize = () => {
      if (state.current.phase !== "idle") { state.current = { ...state.current, ...clampPosition(state.current.x, state.current.y, bounds()) }; paint(); }
      else if (positioned.current) { state.current.x = clampPosition(state.current.x, 0, bounds()).x; latest.current.elementRef.current?.style.setProperty("--doreumi-rest-x", `${state.current.x}px`); }
    };
    const cancel = () => { if (pointer.current?.dragged) suppress.current = true; reset(); };
    // 다른 앱·탭에서 돌아오면 멈춰 있던 귀가를 잇는다.
    const visibility = () => { if (document.hidden) cancel(); else resumeHome(); };
    const focus = () => resumeHome();
    window.addEventListener("resize", resize); window.visualViewport?.addEventListener("resize", resize);
    window.addEventListener("blur", cancel); window.addEventListener("pagehide", cancel); document.addEventListener("visibilitychange", visibility); window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("resize", resize); window.visualViewport?.removeEventListener("resize", resize);
      window.removeEventListener("blur", cancel); window.removeEventListener("pagehide", cancel); document.removeEventListener("visibilitychange", visibility); window.removeEventListener("focus", focus);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      releaseCapture();
    };
  }, [bounds, paint, releaseCapture, reset, resumeHome]);
  // 무대 걷기 밖에서 가만히 서면(달리기·끌기·떨어짐이 끝나면) 그 벽이 쉬는 벽이다.
  useEffect(() => { if (phase === "idle" && !stage.current) setRestSide(side); }, [phase, side]);
  return { phase, side, restSide, atRestSide, wallDocked: !!options.phone && !!options.mobileWallDocking && wallDocked, motion, excursion, interrupt, reset, hold, suspend, settleHere, consumeClick, forgetRest, dockAtRestSide, onMotionFrame, canPlayMotion, pointerHandlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerEnd, onLostPointerCapture: onPointerEnd } };
}
