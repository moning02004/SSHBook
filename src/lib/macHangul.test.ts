import { describe, expect, it } from "vitest";
import { isHangul, MacHangul } from "./macHangul";

const IME = 229;

/** 맥 WebKit 한글 입력기를 흉내 낸다. 입력(input)이 먼저 오고 키 코드 229인 keydown이 뒤따른다. */
function harness() {
  const sent: string[] = [];
  const ime = new MacHangul((d) => sent.push(d));
  /** 이벤트를 xterm에 넘기지 않았으면 true */
  const input = (inputType: string, data: string | null, isComposing = false) => {
    let stopped = false;
    ime.input({ inputType, data, isComposing, stopPropagation: () => (stopped = true) });
    return stopped;
  };
  const key = (keyCode: number, k: string, mods: { ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}) => {
    let stopped = false;
    ime.keydown({ key: k, keyCode, ctrlKey: false, altKey: false, metaKey: false, ...mods, stopPropagation: () => (stopped = true) });
    return stopped;
  };
  /** 자모 하나: 입력기가 입력 칸을 바꾸고(inputs) 229 keydown이 뒤따른다. */
  const jamo = (k: string, ...inputs: [string, string][]) => {
    for (const [t, d] of inputs) input(t, d);
    return key(IME, k);
  };
  return { sent, ime, input, key, jamo };
}
const T = "insertText";
const R = "insertReplacementText";

describe("맥 한글 입력", () => {
  it("가나다: 조합 중인 글자는 들고 있다가 다음 글자가 시작될 때 보내고, Enter 앞에서 마지막 글자를 보낸다", () => {
    const { sent, ime, jamo, key } = harness();
    jamo("ㄱ", [T, "ㄱ"]);
    jamo("ㅏ", [R, "가"]);
    jamo("ㄴ", [R, "간"]);
    expect(sent).toEqual([]);
    expect(ime.pending).toBe("간");
    // 받침 ㄴ이 다음 글자로 넘어간다: 앞 글자를 "가"로 바꾸고 "나"를 새로 넣는다.
    jamo("ㅏ", [R, "가"], [T, "나"]);
    expect(sent).toEqual(["가"]);
    jamo("ㄷ", [R, "낟"]);
    jamo("ㅏ", [R, "나"], [T, "다"]);
    expect(sent).toEqual(["가", "나"]);
    expect(key(13, "Enter")).toBe(false); // Enter는 xterm이 보낸다(들고 있던 글자 다음에)
    expect(sent).toEqual(["가", "나", "다"]);
    expect(ime.pending).toBe("");
  });

  it("한글 입력과 그 뒤의 229 keydown은 xterm에 넘기지 않는다(넘기면 첫 자모를 바로 보내거나 같은 글자를 두 번 보낸다)", () => {
    const { input, key } = harness();
    expect(input(T, "ㅎ")).toBe(true);
    expect(key(IME, "ㅎ")).toBe(true);
    expect(input(R, "하")).toBe(true);
    expect(key(IME, "ㅏ")).toBe(true);
  });

  it("229 keydown이 입력보다 먼저 와도(순서가 뒤집혀도) 한글 키는 xterm에 넘기지 않는다", () => {
    const { sent, key, input } = harness();
    expect(key(IME, "ㅎ")).toBe(true);
    input(T, "ㅎ");
    expect(key(IME, "ㅏ")).toBe(true);
    input(R, "하");
    key(32, " ");
    expect(sent).toEqual(["하"]);
  });

  it("빠르게 쳐서 앞 키를 떼기 전에 다음 입력이 와도 글자를 잃지 않는다", () => {
    const { sent, input, key } = harness();
    // keydown 없이 입력만 몰려 온다.
    input(T, "ㅇ");
    input(R, "아");
    input(R, "안");
    input(R, "아");
    input(T, "녀");
    input(R, "녕");
    key(IME, "ㅇ");
    key(IME, "ㅕ");
    key(32, " ");
    expect(sent).toEqual(["아", "녕"]);
  });

  it("스페이스·방향키·숫자는 들고 있던 글자를 먼저 보내고 자기 글자는 xterm이 보낸다", () => {
    const { sent, jamo, key, input } = harness();
    jamo("ㅁ", [T, "ㅁ"]);
    jamo("ㅏ", [R, "마"]);
    expect(key(32, " ")).toBe(false);
    expect(sent).toEqual(["마"]);
    expect(input(T, " ")).toBe(false);
    jamo("ㄱ", [T, "ㄱ"]);
    expect(key(37, "ArrowLeft")).toBe(false);
    expect(sent).toEqual(["마", "ㄱ"]);
    jamo("ㄴ", [T, "ㄴ"]);
    expect(input(T, "1")).toBe(false); // 숫자는 xterm 쪽으로
    expect(sent).toEqual(["마", "ㄱ", "ㄴ"]);
  });

  it("Shift 같은 보조 키는 조합 중인 글자를 끊지 않는다(ㅆ)", () => {
    const { sent, jamo, key } = harness();
    jamo("ㅇ", [T, "ㅇ"]);
    jamo("ㅣ", [R, "이"]);
    expect(key(16, "Shift")).toBe(false);
    jamo("ㅆ", [R, "있"]);
    expect(sent).toEqual([]);
    key(13, "Enter");
    expect(sent).toEqual(["있"]);
  });

  it("지우기: 입력기가 다시 조합하면 조용히 따르고, 입력기가 넘긴 지우기는 들고 있던 글자만 버린다", () => {
    const { sent, ime, jamo, key } = harness();
    jamo("ㄱ", [T, "ㄱ"]);
    jamo("ㅏ", [R, "가"]);
    jamo("Backspace", [R, "ㄱ"]); // 가 → ㄱ (입력기가 처리)
    expect(ime.pending).toBe("ㄱ");
    expect(key(8, "Backspace")).toBe(true); // ㄱ을 지움: 서버에는 아직 안 갔으니 DEL을 보내지 않는다
    expect(ime.pending).toBe("");
    expect(sent).toEqual([]);
    expect(key(8, "Backspace")).toBe(false); // 들고 있는 것이 없으면 xterm이 DEL을 보낸다
  });

  it("Ctrl·Esc 조합은 들고 있던 글자를 먼저 보내고 xterm에 넘긴다(키 코드가 229여도)", () => {
    const { sent, jamo, key } = harness();
    jamo("ㄱ", [T, "ㄱ"]);
    jamo("ㅏ", [R, "가"]);
    expect(key(67, "ㅊ", { ctrlKey: true })).toBe(false);
    expect(sent).toEqual(["가"]);
    jamo("ㄴ", [T, "ㄴ"]);
    expect(key(IME, "Escape")).toBe(false);
    expect(sent).toEqual(["가", "ㄴ"]);
    jamo("ㄷ", [T, "ㄷ"]);
    expect(key(IME, "c", { ctrlKey: true })).toBe(false);
    expect(sent).toEqual(["가", "ㄴ", "ㄷ"]);
  });

  it("입력기가 처리한 키라도(229) Enter·Tab·방향키는 들고 있던 글자를 먼저 보낸 뒤 xterm에 넘긴다", () => {
    const { sent, jamo, key } = harness();
    jamo("ㄷ", [T, "ㄷ"]);
    jamo("ㅏ", [R, "다"]);
    expect(key(IME, "Enter", { shiftKey: true })).toBe(false); // Shift+Enter는 xterm 쪽 처리기가 줄바꿈을 보낸다
    expect(sent).toEqual(["다"]);
    jamo("ㄱ", [T, "ㄱ"]);
    expect(key(IME, "Tab")).toBe(false);
    expect(key(IME, "ArrowUp")).toBe(false);
    expect(sent).toEqual(["다", "ㄱ"]);
    expect(key(IME, "Shift")).toBe(true); // 보조 키는 글자를 끊지도, xterm에 넘기지도 않는다
  });

  it("조합 세션 안의 입력(조합 이벤트를 쓰는 입력기)은 건드리지 않는다", () => {
    const { sent, ime, input } = harness();
    expect(input(T, "가", true)).toBe(false);
    expect(input(R, "간", true)).toBe(false);
    expect(ime.pending).toBe("");
    expect(sent).toEqual([]);
  });

  it("한글이 아닌 입력과 다른 입력기는 xterm이 그대로 처리한다", () => {
    const { sent, input, key } = harness();
    expect(key(IME, "Process")).toBe(false); // 한글 입력을 보기 전의 다른 입력기 키
    expect(input(T, "a")).toBe(false);
    expect(input(T, "안녕")).toBe(false);
    expect(input(R, "the")).toBe(false); // 들고 있는 것이 없을 때의 바꿔 끼우기(맞춤법 고침 등)
    expect(input("insertFromPaste", "ㄱ")).toBe(false);
    expect(input("insertCompositionText", "가")).toBe(false); // 조합 이벤트를 쓰는 입력기(윈도우 등)
    expect(input(T, null)).toBe(false);
    expect(key(65, "a")).toBe(false);
    expect(sent).toEqual([]);
  });

  it("다른 입력기가 조합을 시작하거나 포커스가 빠지면 들고 있던 글자를 보낸다", () => {
    const { sent, ime, jamo } = harness();
    jamo("ㅂ", [T, "ㅂ"]);
    jamo("ㅏ", [R, "바"]);
    ime.flush();
    expect(sent).toEqual(["바"]);
    ime.flush();
    expect(sent).toEqual(["바"]);
  });

  it("한글 한 글자 판정", () => {
    for (const c of ["ㄱ", "ㅏ", "가", "힣", "ᄀ", "ᅡ", "ꥠ"]) expect(isHangul(c)).toBe(true);
    for (const c of ["a", "1", " ", "가나", "", null, "あ", "漢"]) expect(isHangul(c)).toBe(false);
  });
});
