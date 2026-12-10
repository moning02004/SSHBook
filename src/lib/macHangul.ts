// 맥 한글 입력: 맥 시스템 한글 입력기는 WebKit(앱의 WKWebView)에서 조합 이벤트(compositionstart·update·end)를
// 보내지 않는다. 글자의 첫 자모는 insertText로 입력 칸에 넣고, 그 글자를 다시 조합할 때마다(ㄱ→가→간)
// insertReplacementText로 바꿔 끼우며, 다음 글자는 새 insertText로 넣는다. 키 코드 229인 keydown은 그 입력 뒤에 온다.
// (WebKit 버그 274700: 한글 입력기는 인라인 입력 세션을 만들지 않는다. xterm.js PR #5704)
//
// xterm 6.0.0은 이 방식을 몰라서 첫 자모만 바로 보내고 바꿔 끼운 글자는 버렸다(가나다 → ㄱ나).
// 앞 키를 떼기 전에 다음 입력이 오면 그 글자를 통째로 잃기도 했다.
// 그래서 맥에서는 한글 입력을 xterm보다 먼저 받는다. 조합 중인 글자는 들고 있다가 다음 글자가 시작되거나,
// 한글이 아닌 키를 누르거나, 포커스가 빠질 때 완성된 글자로 보낸다. 들고 있는 동안에는 커서 자리에 보여 준다.

import type { Terminal } from "@xterm/xterm";

/** 입력기가 처리한 키의 키 코드 */
const IME_KEYCODE = 229;
const BACKSPACE = 8;
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"]);

/** 입력기가 처리한 키(229) 가운데 xterm이 따로 처리해야 하는 키(Enter, Tab, 방향키 등) */
const isActionKey = (key: string) =>
  key.length > 1 && !MODIFIERS.has(key) && key !== "Backspace" && key !== "Process" && key !== "Unidentified";

/** 한글 한 글자(자모·음절)인지 */
export function isHangul(text: string | null | undefined): boolean {
  if (!text) return false;
  const cps = [...text];
  if (cps.length !== 1) return false;
  const c = cps[0].codePointAt(0) ?? 0;
  return (
    (c >= 0x1100 && c <= 0x11ff) || // 한글 자모
    (c >= 0x3130 && c <= 0x318f) || // 호환 자모(ㄱ, ㅏ)
    (c >= 0xa960 && c <= 0xa97f) || // 자모 확장 A
    (c >= 0xac00 && c <= 0xd7ff) // 음절, 자모 확장 B
  );
}

export interface ImeInput {
  readonly inputType: string;
  readonly data: string | null;
  /** 조합 세션(compositionstart~end) 안의 입력이면 true. 그런 입력기는 xterm이 처리한다. */
  readonly isComposing?: boolean;
  stopPropagation(): void;
}

export interface ImeKey {
  readonly key: string;
  readonly keyCode: number;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  stopPropagation(): void;
}

/** 맥 한글 입력기의 입력을 받아 완성된 글자로 보낸다. 화면과는 상관없다. */
export class MacHangul {
  /** 조합 중이라 아직 보내지 않은 글자 */
  private held = "";
  /** 이 창에서 맥 한글 입력 방식(insertText·insertReplacementText)을 본 적이 있는지 */
  private seen = false;

  constructor(private readonly send: (data: string) => void) {}

  get pending(): string {
    return this.held;
  }

  /** 들고 있던 글자를 보낸다. */
  flush(): void {
    if (!this.held) return;
    const text = this.held;
    this.held = "";
    this.send(text);
  }

  /** 입력 칸의 input 이벤트(xterm보다 먼저) */
  input(ev: ImeInput): void {
    const data = ev.data;
    if (!data || ev.isComposing) return;
    if (ev.inputType === "insertReplacementText") {
      // 들고 있는 글자를 다시 조합했다(ㄱ→가→간). 들고 있는 것이 없으면 우리 것이 아니다.
      if (!this.held) return;
      this.held = data;
      this.seen = true;
      ev.stopPropagation();
      return;
    }
    if (ev.inputType !== "insertText") return;
    // 새 글자가 들어오면 앞 글자는 완성됐다.
    this.flush();
    // 한글이 아니면(숫자, 기호, 여러 글자) xterm이 그대로 보낸다.
    if (!isHangul(data)) return;
    this.held = data;
    this.seen = true;
    ev.stopPropagation();
  }

  /** 입력 칸의 keydown 이벤트(xterm보다 먼저) */
  keydown(ev: ImeKey): void {
    const chord = ev.ctrlKey || ev.altKey || ev.metaKey || ev.key === "Escape";
    if (ev.keyCode === IME_KEYCODE && !chord && !isActionKey(ev.key)) {
      // 한글 입력기가 처리한 글자 키·지우기. 글자는 input 이벤트로 받았으니 xterm에 넘기지 않는다.
      // 넘기면 xterm이 입력 칸 내용을 비교해 같은 글자를 한 번 더 보낼 수 있다.
      if (this.seen || isHangul(ev.key)) ev.stopPropagation();
      return;
    }
    if (MODIFIERS.has(ev.key)) return;
    // 입력기가 넘긴 지우기: 들고 있던 글자는 아직 서버에 가지 않았으니 버리기만 한다.
    if (ev.keyCode === BACKSPACE && this.held && !chord) {
      this.held = "";
      ev.stopPropagation();
      return;
    }
    // 그 밖의 키(Enter, 스페이스, 방향키, Ctrl·Esc 등): 들고 있던 글자를 먼저 보내 순서를 지킨다.
    this.flush();
  }
}

export interface MacHangulHandle {
  /** 조합 중이던 글자를 바로 보낸다. 키 없이 터미널에 글을 넣기 전에 불러 순서를 지킨다(붙여넣기 등). */
  commit(): void;
  dispose(): void;
}

/**
 * 터미널에 맥 한글 입력 처리를 붙인다. host는 xterm을 연 요소(입력 칸의 조상)다.
 * 이벤트를 host에서 캡처로 받아 입력 칸에 붙은 xterm보다 먼저 처리한다.
 */
export function attachMacHangul(term: Terminal, host: HTMLElement): MacHangulHandle {
  const ime = new MacHangul((data) => term.input(data, true));
  let shown = false;

  // 들고 있는 글자를 xterm의 조합 표시 자리(커서 자리)에 보여 준다. xterm은 조합 이벤트가 있을 때만 그린다.
  const show = () => {
    if (!ime.pending && !shown) return;
    const view = term.element?.querySelector<HTMLElement>(".composition-view");
    const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!view || !screen) return;
    const text = ime.pending;
    const b = term.buffer.active;
    const cw = parseFloat(screen.style.width) / term.cols;
    const ch = parseFloat(screen.style.height) / term.rows;
    if (!text || b.viewportY !== b.baseY || !(cw > 0 && ch > 0)) {
      if (shown) {
        view.classList.remove("active");
        view.textContent = "";
        shown = false;
      }
      return;
    }
    view.textContent = text;
    const s = view.style;
    s.left = `${Math.min(b.cursorX, term.cols - 1) * cw}px`;
    s.top = `${b.cursorY * ch}px`;
    s.height = `${ch}px`;
    s.lineHeight = `${ch}px`;
    s.fontFamily = term.options.fontFamily ?? "";
    s.fontSize = `${term.options.fontSize}px`;
    view.classList.add("active");
    shown = true;
  };

  // xterm 입력 칸에서 온 것만 다룬다(터미널 안의 다른 입력 칸은 건드리지 않는다).
  const mine = (ev: Event) => ev.target === term.textarea;
  const onInput = (ev: Event) => {
    if (!(ev instanceof InputEvent) || !mine(ev)) return;
    ime.input(ev);
    // 위로 올려 보던 중에 치면 맨 아래로 내려간다(xterm이 키를 받을 때 하던 일).
    const b = term.buffer.active;
    if (ime.pending && b.viewportY !== b.baseY && term.options.scrollOnUserInput !== false) term.scrollToBottom();
    show();
  };
  const onKeydown = (ev: Event) => {
    if (!(ev instanceof KeyboardEvent) || !mine(ev)) return;
    ime.keydown(ev);
    show();
  };
  const commit = () => {
    ime.flush();
    show();
  };
  // 다른 입력기가 조합을 시작하거나 터미널에서 포커스가 빠지면 들고 있던 글자를 보낸다.
  const handover = (ev: Event) => mine(ev) && commit();
  host.addEventListener("input", onInput, true);
  host.addEventListener("keydown", onKeydown, true);
  host.addEventListener("compositionstart", handover, true);
  host.addEventListener("focusout", handover);
  // 서버가 앞 글자를 그려 커서가 움직이면 따라간다.
  const render = term.onRender(() => shown && show());

  return {
    commit,
    dispose: () => {
      host.removeEventListener("input", onInput, true);
      host.removeEventListener("keydown", onKeydown, true);
      host.removeEventListener("compositionstart", handover, true);
      host.removeEventListener("focusout", handover);
      render.dispose();
    },
  };
}
