import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { charWidth, EXPIRE_MS, GRACE_MS, Typeahead, WIDE_TAIL, type ScreenView } from "./typeahead";

/** 서버가 그리는 터미널 화면 흉내 */
class Screen implements ScreenView {
  rows: string[][];
  x = 0;
  y = 0;
  alt = false;
  constructor(
    readonly w = 20,
    h = 4,
  ) {
    this.rows = Array.from({ length: h }, () => Array<string>(w).fill(" "));
  }
  normal = () => !this.alt;
  cols = () => this.w;
  cursorX = () => this.x;
  cursorY = () => this.y;
  row = (y: number) => this.rows[y].slice();
  /** 커서 자리에 글자를 쓰고 커서를 옮긴다(셸의 에코) */
  write(text: string) {
    for (const ch of text) {
      const r = this.rows[this.y];
      r[this.x] = ch;
      if (charWidth(ch) === 2) r[this.x + 1] = WIDE_TAIL;
      this.x += charWidth(ch) === 2 ? 2 : 1;
    }
  }
  /** 왼쪽 글자 하나를 지운다("\b \b") */
  backspace() {
    const r = this.rows[this.y];
    const w = r[this.x - 1] === WIDE_TAIL ? 2 : 1;
    this.x -= w;
    for (let i = 0; i < w; i++) r[this.x + i] = " ";
  }
  text(y = this.y) {
    return this.rows[y].filter((c) => c !== WIDE_TAIL).join("").trimEnd();
  }
}

/** 미리 보여 주는 글자들(흐린 글자만) */
const shown = (t: Typeahead) =>
  t
    .view()
    ?.cells.filter((c) => c.typed)
    .map((c) => c.ch)
    .join("") ?? null;

let screen: Screen;
let t: Typeahead;
let changes = 0;

beforeEach(() => {
  vi.useFakeTimers();
  screen = new Screen();
  screen.write("$ ");
  t = new Typeahead(screen, () => changes++, () => Date.now());
  changes = 0;
});
afterEach(() => {
  t.dispose();
  vi.useRealTimers();
});

/** 사용자가 친 것을 서버가 받기 전 */
const type = (s: string) => t.typed(s);
/** 서버가 화면을 바꾼 뒤 */
const server = (f: () => void) => {
  f();
  t.sync();
};

/** 첫 글자를 서버가 돌려줘서 이 줄에서 보여 줘도 되는 상태로 만든다. */
function confirmRow(first = "a") {
  type(first);
  server(() => screen.write(first));
}

describe("입력 미리보기", () => {
  it("서버가 친 글자를 돌려주는 것을 확인한 뒤에만 보여 준다", () => {
    type("a");
    expect(shown(t)).toBeNull(); // 줄의 첫 글자는 아직 모른다
    type("b");
    expect(shown(t)).toBeNull();
    server(() => screen.write("a"));
    // a를 돌려줬으니 아직 오지 않은 b를 보여 준다.
    expect(shown(t)).toBe("b");
    expect(t.view()).toMatchObject({ y: 0, serverX: 3, cursorX: 4 });
    server(() => screen.write("b"));
    expect(t.view()).toBeNull();
    type("cd");
    expect(shown(t)).toBe("cd");
    server(() => screen.write("cd"));
    expect(t.view()).toBeNull();
    expect(screen.text()).toBe("$ abcd");
  });

  it("비밀번호처럼 서버가 글자를 돌려주지 않으면 끝까지 보이지 않는다", () => {
    screen.write("Password: ");
    for (const ch of "secret") {
      type(ch);
      expect(t.view()).toBeNull();
    }
    server(() => {}); // 다른 출력이 와도
    expect(t.view()).toBeNull();
    vi.advanceTimersByTime(EXPIRE_MS + 10);
    type("x");
    expect(t.view()).toBeNull();
  });

  it("한글은 두 칸으로 미리 보여 주고, 서버가 그리면 걷는다", () => {
    confirmRow();
    type("가나");
    const v = t.view()!;
    expect(v.cells.filter((c) => c.typed)).toEqual([
      { x: 3, ch: "가", w: 2, typed: true },
      { x: 5, ch: "나", w: 2, typed: true },
    ]);
    expect(v.cursorX).toBe(7);
    server(() => screen.write("가"));
    expect(shown(t)).toBe("나");
    server(() => screen.write("나"));
    expect(t.view()).toBeNull();
  });

  it("여러 글자를 서버가 한 번에 그려도 맞춘다", () => {
    confirmRow();
    type("bcd");
    server(() => screen.write("bcd"));
    expect(t.view()).toBeNull();
  });

  it("Claude Code처럼 반전 칸(가짜 커서)을 그리고 숨긴 커서를 글자 뒤에 둬도 맞춘다", () => {
    const echo = (ch: string) => {
      screen.write(ch);
      screen.rows[0][screen.x] = " "; // 반전 공백(글자는 빈칸)
      screen.y = 3; // 화면 아래 줄로 갔다가
      screen.y = 0; // 입력 자리로 돌아온다
    };
    type("a");
    server(() => echo("a"));
    type("ㅁㄴ");
    expect(shown(t)).toBe("ㅁㄴ");
    server(() => echo("ㅁ"));
    expect(shown(t)).toBe("ㄴ");
    server(() => echo("ㄴ"));
    expect(t.view()).toBeNull();
  });

  it("지우기는 이 줄에서 친 곳까지만 미리 보여 준다", () => {
    confirmRow();
    type("b");
    server(() => screen.write("b"));
    type("\x7f");
    const v = t.view()!;
    expect(v.cursorX).toBe(3);
    expect(v.cells.find((c) => c.x === 3)).toMatchObject({ ch: " " }); // b 자리를 비워서 덮는다
    server(() => screen.backspace());
    expect(t.view()).toBeNull();
    type("\x7f");
    server(() => screen.backspace());
    // 프롬프트("$ ")는 지우는 것으로 예측하지 않는다: 거두고 다시 확인한다.
    type("\x7f");
    expect(t.view()).toBeNull();
    type("z");
    expect(t.view()).toBeNull();
  });

  it("Enter·방향키 같은 키를 누르면 거두고, 다음 줄은 다시 확인한다", () => {
    confirmRow();
    type("b");
    expect(shown(t)).toBe("b");
    type("\r");
    expect(t.view()).toBeNull();
    server(() => {
      screen.write("b");
      screen.x = 0;
      screen.y = 1;
      screen.write("$ ");
    });
    type("c");
    expect(t.view()).toBeNull(); // 새 줄의 첫 글자
    server(() => screen.write("c"));
    type("x");
    expect(shown(t)).toBe("x");
    type("\x1b[D"); // 왼쪽 방향키
    type("d");
    expect(t.view()).toBeNull();
  });

  it("확인한 뒤에 서버가 같은 줄을 다른 내용으로 바꾸면(같은 줄에서 비밀번호를 물으면) 다시 확인한다", () => {
    confirmRow();
    // 사용자가 아무것도 치지 않았는데 서버가 줄을 지우고 같은 칸 수의 질문을 띄웠다.
    server(() => {
      screen.rows[0].fill(" ");
      screen.x = 0;
      screen.write("P: ");
    });
    expect(screen.x).toBe(3);
    type("s");
    expect(t.view()).toBeNull();
  });

  it("확인한 뒤에 커서가 다른 줄로 가면 앞 내용이 같아도 다시 확인한다", () => {
    confirmRow();
    server(() => {
      screen.x = 0;
      screen.y = 1;
      screen.write("$ a");
    });
    type("s");
    expect(t.view()).toBeNull();
  });

  it("확인한 뒤에 서버가 커서만 옮겨도 다시 확인한다", () => {
    confirmRow();
    server(() => (screen.x = 5)); // 내용은 그대로(빈칸), 커서만 오른쪽으로
    type("s");
    expect(t.view()).toBeNull();
  });

  it("확인한 화면 그대로면 다음 입력도 바로 보여 준다(서버가 다른 곳을 다시 그려도)", () => {
    confirmRow();
    server(() => {
      screen.rows[2] = [..."  status: thinking  "];
    });
    type("b");
    expect(shown(t)).toBe("b");
  });

  it("마우스·포커스·커서 위치 응답은 입력으로 치지 않는다", () => {
    confirmRow();
    type("b");
    for (const r of ["\x1b[<35;10;5M", "\x1b[I", "\x1b[O", "\x1b[12;40R", "\x1b]11;rgb:0000/0000/0000\x1b\\"]) type(r);
    expect(shown(t)).toBe("b");
  });

  it("서버 화면이 예측과 다르면 숨기고, 이어서 맞지 않으면 거둔다", () => {
    confirmRow();
    type("b");
    server(() => screen.write("B")); // 서버가 다른 글자를 그렸다(자동 고침 등)
    expect(t.view()).toBeNull();
    vi.advanceTimersByTime(GRACE_MS + 10);
    type("c");
    expect(t.view()).toBeNull(); // 다시 확인부터
  });

  it("화면 한 번이 여러 조각으로 오면 기다렸다가 맞춘다", () => {
    confirmRow();
    type("b");
    server(() => (screen.y = 3)); // 커서가 다른 줄에 있는 중간 상태
    expect(t.view()).toBeNull();
    server(() => {
      screen.y = 0;
      screen.write("b");
    });
    expect(t.view()).toBeNull();
    type("c");
    expect(shown(t)).toBe("c"); // 확인은 그대로
  });

  it("커서만 잠깐 다른 줄에 다녀오면(상태 줄 갱신이 두 조각으로 옴) 다시 보여 준다", () => {
    confirmRow();
    type("b");
    server(() => (screen.y = 3)); // 상태 줄을 고치는 중간
    expect(t.view()).toBeNull();
    server(() => (screen.y = 0)); // b는 아직 받지 않고 돌아왔다
    expect(shown(t)).toBe("b");
    vi.advanceTimersByTime(GRACE_MS + 10);
    expect(shown(t)).toBe("b");
  });

  it("조각나서 온 화면을 맞춘 뒤에는 커서만 다녀오는 갱신에 다시 보여 준다", () => {
    confirmRow();
    type("bc");
    server(() => {
      screen.write("b"); // b를 그리고
      screen.y = 3; // 커서는 상태 줄에(다음 조각에서 돌아온다)
    });
    expect(t.view()).toBeNull();
    server(() => (screen.y = 0));
    expect(shown(t)).toBe("c");
    server(() => (screen.y = 3)); // 상태 줄 갱신 중간
    expect(t.view()).toBeNull();
    server(() => (screen.y = 0));
    expect(shown(t)).toBe("c");
  });

  it("서버가 입력 줄을 바꿨다가 처음 모습으로 되돌리면(친 글자를 받고도 그리지 않음) 다시 보여 주지 않는다", () => {
    const changes: Array<() => void> = [
      // 셸이 한글 바이트를 단축키로 받아 줄을 "(arg: 4) $ a"로 다시 그렸다.
      () => {
        screen.rows[0] = [..."(arg: 4) $ a".padEnd(20)];
        screen.x = 12;
      },
      // 같은 일을 하고 커서는 다른 줄에 두었다.
      () => {
        screen.rows[0] = [..."(arg: 4) $ a".padEnd(20)];
        screen.y = 3;
      },
      // 친 글자를 그리다가(커서는 아직 다른 줄에)
      () => {
        screen.write("b");
        screen.y = 3;
      },
    ];
    for (const change of changes) {
      t.reset();
      screen = new Screen();
      screen.write("$ ");
      t = new Typeahead(screen, () => {}, () => Date.now());
      confirmRow();
      type("bc");
      expect(shown(t)).toBe("bc");
      const before = screen.row(0);
      server(change);
      expect(t.view()).toBeNull();
      // 처음 모습으로 되돌렸다(친 글자는 그리지 않았다).
      server(() => {
        screen.rows[0] = before.slice();
        screen.x = 3;
        screen.y = 0;
      });
      expect(t.view()).toBeNull();
      vi.advanceTimersByTime(GRACE_MS + 10);
      expect(t.view()).toBeNull();
      type("d");
      expect(t.view()).toBeNull(); // 다시 확인부터
    }
  });

  it("서버가 오래 답하지 않으면 거둔다", () => {
    confirmRow();
    type("b");
    expect(shown(t)).toBe("b");
    vi.advanceTimersByTime(EXPIRE_MS + 10);
    expect(t.view()).toBeNull();
  });

  it("줄 끝을 넘는 글자, 미리 보여 줄 수 없는 글자, 대체 화면에서는 예측하지 않는다", () => {
    confirmRow();
    type("x".repeat(30));
    expect(t.view()).toBeNull();
    confirmRow("y");
    type("é");
    expect(t.view()).toBeNull();
    confirmRow("z");
    screen.alt = true;
    type("w");
    expect(t.view()).toBeNull();
  });
});
