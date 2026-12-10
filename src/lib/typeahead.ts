// 입력 미리보기: SSH 서버가 친 글자를 돌려주기 전에 그 글자를 커서 자리에 먼저 흐리게 보여 준다.
//
// SSH에서는 화면의 글자를 서버가 그려 보낸다. 서버 답이 늦으면 친 글자가 늦게 찍히고, 한글은 조합 중인
// 글자가 같은 칸에 겹쳐 그려져(ㅁ→ㄴ→ㅇ→ㄹ) 입력이 씹히는 것처럼 보였다. mosh·VS Code의 로컬 에코와 같은 방식이다.
//
// - 터미널 화면(버퍼)은 건드리지 않는다. 위에 덮어 그리기만 하고, 서버가 같은 글자를 그리면 걷는다.
// - 서버가 글자를 돌려주지 않는 곳(비밀번호 입력 등)에서는 보이지 않는다. 그 줄에서 서버가 친 글자를 그대로
//   돌려주는 것을 한 번 확인한 뒤에만 보여 주고, Enter·방향키 같은 키를 누르거나 줄이 바뀌면 다시 확인한다.
// - 서버 화면이 예측과 다르면 바로 거두고 서버 화면을 그대로 보여 준다.

import type { Terminal } from "@xterm/xterm";

/** 넓은 글자(한글 등)의 둘째 칸 */
export const WIDE_TAIL = "\0";

/** 미리보기가 읽는 터미널 화면 */
export interface ScreenView {
  /** 일반 화면인지(vim·tmux 같은 전체 화면 프로그램의 대체 화면이 아님) */
  normal(): boolean;
  cols(): number;
  cursorX(): number;
  /** 커서 줄(화면 맨 위가 0) */
  cursorY(): number;
  /** 화면 y줄의 칸들. 넓은 글자의 둘째 칸은 WIDE_TAIL, 빈 칸은 " " */
  row(y: number): string[];
}

/** 덮어 그릴 것. cells의 ch가 " "이면 빈칸으로 덮는다(지운 글자·서버 커서 자리). */
export interface PreviewView {
  y: number;
  cells: { x: number; ch: string; w: 1 | 2; typed: boolean }[];
  /** 예측한 커서 칸 */
  cursorX: number;
  /** 서버 커서 칸 */
  serverX: number;
}

type Op = { kind: "ins"; ch: string; w: 1 | 2 } | { kind: "del" };

/** 이만큼 서버가 아무것도 확인해 주지 않으면 거둔다(서버가 글자를 그만 돌려주는 경우). */
export const EXPIRE_MS = 3000;
/** 서버 화면이 예측과 달라도 이만큼은 다음 출력을 기다린다(화면 한 번이 여러 조각으로 올 때). */
export const GRACE_MS = 150;

/** 미리 보여 줄 수 있는 글자의 폭. 영문·숫자·기호는 1, 한글·한자는 2, 그 밖은 0(미리 보여 주지 않음) */
export function charWidth(ch: string): 0 | 1 | 2 {
  const c = ch.codePointAt(0) ?? 0;
  if (c >= 0x20 && c <= 0x7e) return 1;
  if (
    (c >= 0xac00 && c <= 0xd7a3) || // 한글 음절
    (c >= 0x3131 && c <= 0x318e) || // 한글 호환 자모(ㄱ, ㅏ)
    (c >= 0x1100 && c <= 0x115f) || // 한글 첫소리 자모
    (c >= 0x3400 && c <= 0x4dbf) || // 한자
    (c >= 0x4e00 && c <= 0x9fff)
  )
    return 2;
  return 0;
}

// 키가 아니라 터미널이 스스로 보내는 응답·보고. 입력 예측과 상관없으니 건너뛴다.
// (마우스, 창 포커스, 커서 위치·장치 속성·모드 응답, 색 같은 OSC 응답, DCS 응답)
const REPORT =
  /^(?:\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}|\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[[?>=][\d;]*c|\x1b\[\??[\d;]*\$y|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1bP[\s\S]*?\x1b\\)+$/;

/** 넓은 글자의 반쪽을 덮어쓰면 나머지 반쪽도 지운다(터미널이 그렇게 한다). */
function clearWide(cells: string[], x: number) {
  if (cells[x] === WIDE_TAIL && x > 0) cells[x - 1] = " ";
  else if (cells[x + 1] === WIDE_TAIL) cells[x + 1] = " ";
}

function same(a: string[], b: string[], lo: number, hi: number): boolean {
  for (let x = lo; x < hi; x++) if ((a[x] ?? " ") !== (b[x] ?? " ")) return false;
  return true;
}

export class Typeahead {
  /** 보냈지만 서버 화면에서 아직 확인하지 못한 입력 */
  private ops: Op[] = [];
  /** 마지막으로 맞춰 본 서버 화면(입력이 쌓여 있을 때만) */
  private base: { y: number; x: number; cells: string[] } | null = null;
  /** 이 줄에서 입력을 시작한 칸(이보다 왼쪽은 프롬프트로 본다) */
  private startX = 0;
  /** 이 줄에서 서버가 친 글자를 그대로 돌려주는 것을 확인했는지 */
  private confirmed = false;
  /** 서버 화면이 예측과 어긋나기 시작한 때(0: 어긋나지 않음) */
  private staleSince = 0;
  /** 어긋난 동안 서버가 입력 줄을 바꾼 적이 있는지 */
  private touched = false;
  private lastProgress = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly screen: ScreenView,
    private readonly onChange: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** 사용자가 친 것(서버로 보내기 전에 부른다) */
  typed(data: string): void {
    if (REPORT.test(data)) return;
    if (!this.screen.normal()) return this.reset();
    const had = this.ops.length;
    for (const ch of data) {
      const ok = ch === "\x7f" || ch === "\b" ? this.pushDel() : this.pushIns(ch);
      if (!ok) return this.reset();
    }
    if (this.ops.length !== had) this.changed();
  }

  /** 서버 출력이 화면에 반영된 뒤에 부른다. */
  sync(): void {
    // 쌓인 입력이 없으면 할 일이 없다(다음 입력을 시작할 때 화면이 그대로인지 본다).
    if (!this.ops.length) return;
    if (!this.screen.normal()) return this.reset();
    const b = this.base!;
    const y = this.screen.cursorY();
    const x = this.screen.cursorX();
    const row = this.screen.row(b.y);
    if (y === b.y) {
      // 앞에서부터 몇 개까지 서버가 그렸는지 본다(여러 글자가 한 번에 올 수 있다).
      for (let k = this.ops.length; k >= 1; k--) {
        const e = this.expected(k);
        if (e && e.x === x && same(row, e.cells, e.lo, e.hi)) {
          this.ops.splice(0, k);
          this.confirmed = true;
          this.base = { y, x, cells: row };
          this.staleSince = 0;
          this.touched = false;
          this.lastProgress = this.now();
          return this.changed();
        }
      }
    }
    const e = this.expected(this.ops.length);
    if (!e) return this.reset();
    const asBefore = same(row, b.cells, Math.min(e.lo, b.x), Math.max(e.hi, b.x + 1));
    // 서버가 아직 아무것도 받지 않았다(화면이 그대로다).
    if (y === b.y && x === b.x && asBefore) {
      // 어긋났다가 돌아왔다. 그동안 커서만 잠깐 다른 곳에 다녀왔으면(상태 줄 갱신 등) 다시 보여 준다.
      // 입력 줄이 바뀌었다가 되돌아왔으면 서버가 친 글자를 받고도 그리지 않은 것이라(셸이 단축키로 받는 등)
      // 다시 보여 주지 않고 거둔다.
      if (this.staleSince && !this.touched) {
        this.staleSince = 0;
        this.changed();
      }
      return;
    }
    // 예측과 다르다. 화면 한 번이 여러 조각으로 오는 중일 수 있어서 잠깐 숨기고 다음 출력을 기다린다.
    if (!asBefore) this.touched = true;
    if (!this.staleSince) {
      this.staleSince = this.now();
      this.changed();
    }
  }

  /** 예측을 모두 거두고 다음 입력부터 다시 확인한다. */
  reset(): void {
    const had = this.ops.length > 0;
    this.ops = [];
    this.base = null;
    this.confirmed = false;
    this.staleSince = 0;
    this.touched = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (had) this.onChange();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** 지금 덮어 그릴 것. 보여 줄 것이 없으면 null */
  view(): PreviewView | null {
    if (!this.ops.length || !this.confirmed || this.staleSince || !this.base) return null;
    const e = this.expected(this.ops.length);
    if (!e) return null;
    const b = this.base;
    // 서버 커서 자리도 덮는다(서버 커서와 예측한 커서가 함께 보이지 않게).
    const lo = Math.min(e.lo, b.x, e.x);
    const hi = Math.min(Math.max(e.hi, b.x + 1), e.cells.length);
    const cells: PreviewView["cells"] = [];
    for (let x = lo; x < hi; x++) {
      const ch = e.cells[x];
      if (ch === WIDE_TAIL) continue;
      const w = e.cells[x + 1] === WIDE_TAIL ? 2 : 1;
      cells.push({ x, ch, w, typed: ch !== " " && !(b.cells[x] === ch && (w === 1 || b.cells[x + 1] === WIDE_TAIL)) });
    }
    return { y: b.y, cells, cursorX: e.x, serverX: b.x };
  }

  private pushIns(ch: string): boolean {
    const w = charWidth(ch);
    if (!w || !this.begin()) return false;
    const e = this.expected(this.ops.length);
    // 줄 끝을 넘으면(줄바꿈) 예측하지 않는다.
    if (!e || e.x + w > this.screen.cols()) return false;
    this.ops.push({ kind: "ins", ch, w });
    return true;
  }

  private pushDel(): boolean {
    if (!this.begin()) return false;
    const e = this.expected(this.ops.length);
    // 이 줄에서 입력을 시작한 곳보다 왼쪽(프롬프트)을 지우는 것으로는 예측하지 않는다.
    if (!e || e.x <= this.startX) return false;
    this.ops.push({ kind: "del" });
    return true;
  }

  /** 예측을 처음 쌓을 때 지금 서버 화면을 기준으로 잡는다. */
  private begin(): boolean {
    if (this.ops.length) return true;
    const y = this.screen.cursorY();
    const x = this.screen.cursorX();
    if (x >= this.screen.cols()) return false;
    const cells = this.screen.row(y);
    // 마지막으로 맞춰 본 화면 그대로인지: 커서 자리와 커서 앞 내용이 같아야 한다.
    // 다르면(서버가 같은 줄에 비밀번호를 묻는 등) 이 줄에서 다시 확인한다.
    const last = this.base;
    const sameSpot = !!last && last.y === y && last.x === x && same(cells, last.cells, 0, x);
    if (!sameSpot) {
      this.startX = x;
      this.confirmed = false;
    }
    this.base = { y, x, cells };
    this.staleSince = 0;
    this.touched = false;
    this.lastProgress = this.now();
    return true;
  }

  /** 기준 화면에 앞의 k개 입력을 적용한 모습. lo~hi는 바뀐 칸 */
  private expected(k: number): { x: number; cells: string[]; lo: number; hi: number } | null {
    const b = this.base;
    if (!b) return null;
    const cells = b.cells.slice();
    let x = b.x;
    let lo = b.x;
    let hi = b.x;
    for (let i = 0; i < k; i++) {
      const op = this.ops[i];
      if (op.kind === "ins") {
        if (x + op.w > cells.length) return null;
        clearWide(cells, x);
        if (op.w === 2) clearWide(cells, x + 1);
        cells[x] = op.ch;
        if (op.w === 2) cells[x + 1] = WIDE_TAIL;
        lo = Math.min(lo, x);
        hi = Math.max(hi, x + op.w);
        x += op.w;
      } else {
        if (x <= 0) return null;
        const w = cells[x - 1] === WIDE_TAIL ? 2 : 1;
        x -= w;
        for (let j = x; j < x + w; j++) cells[j] = " ";
        lo = Math.min(lo, x);
        hi = Math.max(hi, x + w);
      }
    }
    return { x, cells, lo, hi };
  }

  private changed() {
    this.arm();
    this.onChange();
  }

  private arm() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.ops.length) return;
    const due = this.staleSince ? this.staleSince + GRACE_MS : this.lastProgress + EXPIRE_MS;
    this.timer = setTimeout(() => this.tick(), Math.max(0, due - this.now()));
  }

  private tick() {
    this.timer = null;
    if (!this.ops.length) return;
    const t = this.now();
    if ((this.staleSince && t - this.staleSince >= GRACE_MS) || t - this.lastProgress >= EXPIRE_MS) return this.reset();
    this.arm();
  }
}

// ---- xterm 위에 그리기 ----

export interface Preview {
  /** 사용자가 친 것(서버로 보내기 전에) */
  typed(data: string): void;
  /** 서버 출력을 화면에 반영한 뒤 */
  sync(): void;
  reset(): void;
  dispose(): void;
}

/** xterm 화면을 미리보기가 읽는 모양으로 */
function screenOf(term: Terminal): ScreenView {
  return {
    normal: () => term.buffer.active.type === "normal",
    cols: () => term.cols,
    cursorX: () => term.buffer.active.cursorX,
    cursorY: () => term.buffer.active.cursorY,
    row: (y) => {
      const b = term.buffer.active;
      const out = new Array<string>(term.cols).fill(" ");
      const line = b.getLine(b.baseY + y);
      if (!line) return out;
      const cell = b.getNullCell();
      for (let x = 0; x < term.cols; x++) {
        if (!line.getCell(x, cell)) break;
        out[x] = cell.getWidth() === 0 ? WIDE_TAIL : cell.getChars() || " ";
      }
      return out;
    },
  };
}

function rgb(s: string | undefined): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec((s ?? "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 글자색을 바탕색 쪽으로 흐리게 */
function dimmed(fg: string, bg: string): string {
  const a = rgb(fg);
  const b = rgb(bg);
  if (!a || !b) return fg;
  return `rgb(${a.map((v, i) => Math.round(v * 0.55 + b[i] * 0.45)).join(", ")})`;
}

/**
 * 열린 xterm 위에 미리보기를 붙인다. 화면에 붙은 뒤(term.open 뒤)에 부른다.
 * enabled가 false면 아무것도 그리지 않는다(설정에서 끈 경우).
 */
export function attachPreview(term: Terminal, enabled: () => boolean): Preview | null {
  const root = term.element;
  const screenEl = root?.querySelector<HTMLElement>(".xterm-screen");
  if (!root || !screenEl) return null;
  const layer = document.createElement("div");
  layer.className = "typeahead";
  layer.setAttribute("aria-hidden", "true");
  screenEl.appendChild(layer);

  let frame = 0;
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const engine = new Typeahead(screenOf(term), schedule);
  const subs = [term.onRender(schedule), term.onScroll(schedule), term.onResize(() => engine.reset())];

  // 조합 중인 글자(한글)와 입력기 창을 미리 보여 준 글자 뒤로 옮긴다. xterm은 left·top만 쓰므로 transform은 겹치지 않는다.
  const shift = (dx: string) => {
    const comp = root.querySelector<HTMLElement>(".composition-view");
    if (comp && comp.style.transform !== dx) comp.style.transform = dx;
    const ta = term.textarea;
    if (ta && ta.style.transform !== dx) ta.style.transform = dx;
  };

  function clear() {
    if (layer.childElementCount) layer.replaceChildren();
    shift("");
  }

  function paint() {
    frame = 0;
    const v = enabled() ? engine.view() : null;
    const b = term.buffer.active;
    // 위로 올려 보는 중이면 커서 줄이 화면에 없다.
    if (!v || b.viewportY !== b.baseY) return clear();
    const cw = parseFloat(screenEl!.style.width) / term.cols;
    const chh = parseFloat(screenEl!.style.height) / term.rows;
    if (!(cw > 0 && chh > 0)) return clear();
    const theme = term.options.theme ?? {};
    const bg = theme.background ?? "#000000";
    const fg = theme.foreground ?? "#ffffff";
    const faint = dimmed(fg, bg);
    const font = `${term.options.fontWeight ?? "normal"} ${term.options.fontSize}px ${term.options.fontFamily}`;
    const top = `${v.y * chh}px`;
    const nodes: HTMLElement[] = v.cells.map((c) => {
      const n = document.createElement("span");
      n.className = c.typed ? "typeahead-cell typed" : "typeahead-cell";
      n.textContent = c.ch === " " ? "" : c.ch;
      const s = n.style;
      s.left = `${c.x * cw}px`;
      s.top = top;
      s.width = `${c.w * cw}px`;
      s.height = `${chh}px`;
      s.lineHeight = `${chh}px`;
      s.font = font;
      s.background = bg;
      s.color = c.typed ? faint : fg;
      return n;
    });
    const cur = document.createElement("span");
    cur.className = `typeahead-cursor ${term.options.cursorStyle ?? "block"}`;
    cur.style.left = `${v.cursorX * cw}px`;
    cur.style.top = top;
    cur.style.width = `${cw}px`;
    cur.style.height = `${chh}px`;
    cur.style.setProperty("--cursor", theme.cursor ?? fg);
    nodes.push(cur);
    layer.replaceChildren(...nodes);
    shift(`translateX(${(v.cursorX - v.serverX) * cw}px)`);
  }

  return {
    typed: (d) => engine.typed(d),
    sync: () => engine.sync(),
    reset: () => engine.reset(),
    dispose: () => {
      engine.dispose();
      subs.forEach((s) => s.dispose());
      if (frame) cancelAnimationFrame(frame);
      clear();
      layer.remove();
    },
  };
}
