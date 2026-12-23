/**
 * 화면 전체를 덮는 흐린 창(backdrop-filter)이 떠 있는 동안, 창 뒤에서 끝없이 되풀이하는 움직임을 쉬게 한다
 * (브라우저 전용, 2026-12-23 형 지시 "흐린창 뒤 움직임 멈춰" "사용자 경험 지장없게").
 *
 * 흐린 바탕은 뒤가 한 점이라도 바뀌면 화면 전체를 다시 흐리게 만든다. 홈에 안내 창이 떠 있으면 창 뒤의 작은 움직임 18개 때문에
 * 초당 60장을 새로 만들었고, 그래픽 가속이 없는 PC 에서는 그 일이 코어 하나를 다 썼다.
 *
 * - 창을 세지 않는다. 창 부품이 여닫을 때마다 알리게 하면 겹친 창 · 뒤로 가기 · 닫히는 움직임에서 숫자가 어긋날 수 있다.
 *   그 대신 "지금 맨 위에 있는 흐린 창"을 문서에서 다시 찾는다. 못 찾으면 모두 풀린다. 새 창을 만들어도 따로 부를 것이 없다.
 * - 평소에는 <html> 의 표식(hasMarks · useScrollLock 이 다는 것)만 본다. 표식이 있는 동안에만 창이 붙고 빠지는 것을 본다.
 * - 흐리지 않고 어둡게만 덮는 창, 화면 일부만 덮는 흐림은 대상이 아니다. 뒤가 또렷이 보여 멈춘 것이 눈에 띈다.
 * - 창 안의 것과 창보다 위에 그려지는 것(알림 띠, 창 위로 뜬 메뉴)은 그대로 움직인다.
 * - 한 번 하고 끝나는 CSS 움직임은 건드리지 않는다. 중간에 멈추면 닫았을 때 어색한 모습이 드러난다.
 * - 도름이와 눈처럼 스크립트가 그리는 것은 그리기 고리를 통째로 쉰다(watchVeil). 달리는 중이었으면 그 자세로 서고,
 *   쉰 시간은 세지 않으므로 닫으면 그 자리에서 이어 간다.
 * - 되풀이 움직임은 pause() 대신 재생 속도를 0 으로 둔다. pause() · play() 를 한 번이라도 부른 CSS 움직임은 그 뒤로
 *   animation-play-state(마우스를 올리면 멈춤 등)를 따르지 않는다. 속도는 그 규칙과 상관이 없고, 되돌리면 멈춘 자리에서 이어 간다.
 */

const PAGE_MARKS = ["data-has-modal", "data-has-global-modal", "data-scroll-lock-fixed"];
const WINDOWS = '[data-global-modal], [aria-modal="true"], [role="dialog"], [role="alertdialog"], .modal-shade';
/** 창이 붙은 뒤에 층이나 흐림이 정해지는 것(도름이가 창 아래로 내려가는 것 등)을 한 번 더 보는 때. */
const SETTLE_MS = 300;

type Watcher = { target: () => Element | null; behind: boolean; change: (behind: boolean) => void };
type Layer = { el: Element; z: number };

const watchers = new Set<Watcher>();
const slowed = new Map<Animation, number>();
let veil: Element | null = null;
let frame = 0;
let settle: ReturnType<typeof setTimeout> | undefined;
let requestCheck: ((onlyIfMoved?: boolean) => void) | null = null;
/** 모아 둔 요청 가운데 하나라도 다 훑으라고 했으면 다 훑는다. */
let full = false;
let aimWindows: (() => void) | null = null;

const blurs = (style: CSSStyleDeclaration) => {
  const value = style.backdropFilter || (style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter || "";
  return value.includes("blur(") && !value.includes("blur(0px)");
};

function coversScreen(el: Element) {
  const box = el.getBoundingClientRect(), root = document.documentElement;
  return box.left <= 1 && box.top <= 1 && box.right >= root.clientWidth - 1 && box.bottom >= Math.min(window.innerHeight, root.clientHeight) - 1;
}

/** 화면 가운데에 겹쳐 있는 것을 위에서부터 보며, 화면을 다 덮는 첫 흐림을 찾는다. */
function findVeil(): Element | null {
  for (const el of document.elementsFromPoint(window.innerWidth / 2, window.innerHeight / 2)) {
    const style = getComputedStyle(el);
    if (blurs(style) && style.visibility !== "hidden" && coversScreen(el)) return el;
  }
  return null;
}

/** 이 요소가 제 안의 것들을 한 층으로 묶어 그리는가(쌓임 맥락). 묶으면 그 층의 높이를, 아니면 null 을 준다. */
function layerOf(el: Element): number | null {
  const s = getComputedStyle(el), z = Number.parseInt(s.zIndex, 10);
  if (Number.isFinite(z)) {
    const parent = el.parentElement ? getComputedStyle(el.parentElement).display : "";
    if (s.position !== "static" || /flex|grid/.test(parent)) return z;
  }
  const grouped = s.position === "fixed" || s.position === "sticky" || Number(s.opacity) < 1 || s.transform !== "none" || s.filter !== "none"
    || (s.translate && s.translate !== "none") || (s.rotate && s.rotate !== "none") || (s.scale && s.scale !== "none")
    || blurs(s) || s.perspective !== "none" || s.clipPath !== "none" || s.isolation === "isolate" || s.mixBlendMode !== "normal"
    || (s.maskImage && s.maskImage !== "none") || s.contentVisibility === "auto" || (s.containerType && s.containerType !== "normal")
    || /transform|opacity|filter|perspective|translate|rotate|scale|mask|clip-path|isolation|position|z-index/.test(s.willChange)
    || /paint|layout|strict|content/.test(s.contain);
  return grouped ? 0 : null;
}

const comesBefore = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** 한 번 훑는 동안 쓰는 "이 요소가 veil 뒤에 그려지는가". 조상을 바깥에서부터 보다가 앞뒤가 갈리는 층에서 그만둔다(안쪽 모양은 읽지 않는다). */
function behindTest(top: Element) {
  const known = new Map<Element, number | null>();
  const zOf = (el: Element) => { let z = known.get(el); if (z === undefined) { z = layerOf(el); known.set(el, z); } return z; };
  const line = (el: Element) => { const all: Element[] = []; for (let at: Element | null = el; at; at = at.parentElement) all.push(at); return all.reverse(); };
  // 바탕과 창이 나란히 놓인 창(신고 창 등)은 그 둘을 감싼 고정 상자까지가 창이다.
  const parent = top.parentElement;
  const win = getComputedStyle(top).position === "absolute" && parent && getComputedStyle(parent).position === "fixed" ? parent : top;
  const mine: Layer[] = [];
  for (const el of line(top)) { const z = zOf(el); if (z !== null) mine.push({ el, z }); }
  return (el: Element, pseudo?: string | null) => {
    // 창을 품은 상자가 멈추면 창도 함께 멈춘 것처럼 보인다.
    if (!el.isConnected || win.contains(el) || el.contains(win)) return false;
    const screen = document.fullscreenElement;
    if (screen?.contains(el) && !screen.contains(top)) return false;
    let i = 0;
    for (const at of line(el)) {
      const z = zOf(at);
      if (z === null) continue;
      const b = mine[i];
      if (!b) return false;
      if (at === b.el) { i++; continue; }
      return z !== b.z ? z < b.z : comesBefore(at, b.el);
    }
    const b = mine[i];
    // ::before · ::after 가 제 층을 갖고 있으면 그 높이로 본다.
    const own = b && pseudo ? getComputedStyle(el, pseudo) : null, high = own && own.position !== "static" ? Number.parseInt(own.zIndex, 10) : NaN;
    if (high > 0) return high < b.z || (high === b.z && comesBefore(el, b.el));
    // 층을 만들지 않는 요소: 창의 층이 0 이면 문서에서 뒤에 오는 position: relative 가 창 위에 그려질 수 있다. 앞에 오는 것만 뒤로 본다
    // (뒤인데 안 쉬는 것은 괜찮고, 창 위에 보이는 것이 멈추면 안 된다).
    return Boolean(b) && (b.z > 0 || (b.z === 0 && comesBefore(el, b.el)));
  };
}

type Behind = ReturnType<typeof behindTest>;
const isBehind = (animation: Animation, behind: Behind) => {
  const effect = animation.effect instanceof KeyframeEffect ? animation.effect : null;
  return Boolean(effect?.target && behind(effect.target, effect.pseudoElement));
};

function resume(animation: Animation, rate: number) {
  slowed.delete(animation);
  // 그 사이에 주인이 속도를 정했으면 그대로 둔다.
  if (animation.playbackRate === 0) animation.playbackRate = rate;
}

function slowDown(animations: Animation[], behind: Behind) {
  for (const animation of animations) {
    // 멈춰 있는 것(마우스를 올려 멈춤 등)도 함께 0 으로 둔다. 창이 떠 있는 동안 다시 돌기 시작하지 않고, 풀면 멈춘 채로 돌아간다.
    if (slowed.has(animation) || animation.playbackRate === 0 || animation.timeline !== document.timeline) continue;
    if (animation.effect?.getComputedTiming().iterations !== Infinity) continue;
    if (!isBehind(animation, behind)) continue;
    slowed.set(animation, animation.playbackRate);
    animation.playbackRate = 0;
  }
}

function check() {
  const next = findVeil(), behind = next ? behindTest(next) : null;
  for (const [animation, rate] of slowed) if (!behind || !isBehind(animation, behind)) resume(animation, rate);
  if (behind) slowDown(document.getAnimations(), behind);
  if (next !== veil) { veil = next; followVeil(); }
  aimWindows?.();
  for (const watcher of [...watchers]) tell(watcher, behind);
}

function tell(watcher: Watcher, behind: Behind | null) {
  const target = behind ? watcher.target() : null;
  const now = Boolean(behind && target && behind(target));
  if (now === watcher.behind) return;
  watcher.behind = now;
  watcher.change(now);
}

let veilStyle: MutationObserver | null = null;
let veilSize: ResizeObserver | null = null;

/** 창이 문서에 남은 채 숨거나 흐림을 걷는 때와, 떠 있는 동안 새로 시작한 되풀이 움직임을 본다. */
function followVeil() {
  veilStyle?.disconnect(); veilSize?.disconnect();
  document.removeEventListener("animationstart", onStart, true);
  document.removeEventListener("pointerdown", onTouch, true);
  if (!veil) return;
  veilStyle ??= new MutationObserver(() => requestCheck?.());
  veilStyle.observe(veil, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
  if (typeof ResizeObserver !== "undefined") { veilSize ??= new ResizeObserver(() => requestCheck?.()); veilSize.observe(veil); }
  document.addEventListener("animationstart", onStart, true);
  document.addEventListener("pointerdown", onTouch, true);
}

function onStart(event: AnimationEvent) {
  if (!veil?.isConnected || !(event.target instanceof Element)) return;
  slowDown(event.target.getAnimations({ subtree: true }), behindTest(veil));
}
/** 누른 뒤에는 0.3초 지나 한 번, 맨 위의 창이 그대로인지만 본다. 누르는 순간에 다 훑으면 느린 PC 에서 누를 때마다 몇 ms 가 든다(2026-12-23 잼). */
const onTouch = () => requestCheck?.(true);

/** 모든 화면에 한 번 붙인다(VeilPause). 되돌려 주는 함수는 모두 풀고 멈춘다. */
export function startVeilPause(): () => void {
  if (typeof document.getAnimations !== "function" || typeof MutationObserver === "undefined") return () => {};
  const html = document.documentElement;
  const look = () => { if (full || findVeil() !== veil) check(); };
  requestCheck = (onlyIfMoved = false) => {
    if (!onlyIfMoved) full = true;
    if (!onlyIfMoved && !frame) frame = requestAnimationFrame(() => { frame = 0; look(); });
    clearTimeout(settle);
    settle = setTimeout(() => { look(); full = false; }, SETTLE_MS);
  };
  const touches = (nodes: NodeList) => [...nodes].some((node) => node instanceof Element && (node === veil || node.matches(WINDOWS) || node.querySelector(WINDOWS)));
  const windows = new MutationObserver((records) => {
    if ((veil && !veil.isConnected) || records.some((r) => r.type === "attributes" || touches(r.addedNodes) || touches(r.removedNodes))) requestCheck?.();
  });
  // 표식이 있거나 창이 떠 있는 동안에만 본다. 표식이 먼저 빠지고 창이 닫히는 움직임으로 더 남을 수도, 창이 먼저 사라질 수도 있어서
  // 표식이 바뀔 때와 창을 다시 찾은 뒤, 두 곳에서 같은 물음으로 정한다.
  let watching = false;
  const aim = aimWindows = () => {
    const need = Boolean(veil) || PAGE_MARKS.some((mark) => html.hasAttribute(mark));
    if (need === watching) return;
    watching = need;
    if (need) windows.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "aria-modal", "data-global-modal"] });
    else windows.disconnect();
  };
  const follow = () => { aim(); requestCheck?.(); };
  const marks = new MutationObserver(follow);
  marks.observe(html, { attributes: true, attributeFilter: PAGE_MARKS });
  if (PAGE_MARKS.some((mark) => html.hasAttribute(mark))) follow();
  return () => {
    marks.disconnect(); windows.disconnect(); requestCheck = aimWindows = null;
    cancelAnimationFrame(frame); frame = 0; clearTimeout(settle); full = false;
    for (const [animation, rate] of [...slowed]) resume(animation, rate);
    veil = null; followVeil();
    for (const watcher of [...watchers]) tell(watcher, null);
  };
}

/** 스크립트가 그리는 움직임(도름이 · 눈 내림)의 주인이 부른다. target 이 흐린 창 뒤로 들어가고 나올 때 알린다. */
export function watchVeil(target: () => Element | null, change: (behind: boolean) => void): () => void {
  const watcher: Watcher = { target, behind: false, change };
  watchers.add(watcher);
  if (veil?.isConnected) tell(watcher, behindTest(veil));
  return () => { watchers.delete(watcher); };
}

/** 되풀이 넘김용 setInterval. 흐린 창 뒤에 있는 동안은 남은 시간을 쥔 채 쉬었다가, 풀리면 그만큼만 더 기다린다. */
export function veilInterval(target: () => Element | null, run: () => void, every: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined, due = 0, left = every;
  const wait = (ms: number) => { due = performance.now() + ms; timer = setTimeout(() => { wait(every); run(); }, ms); };
  wait(every);
  const stop = watchVeil(target, (behind) => {
    if (behind) { left = Math.max(0, due - performance.now()); clearTimeout(timer); } else wait(left);
  });
  return () => { stop(); clearTimeout(timer); };
}
