import { describe, expect, it } from "vitest";
import { splitArgs, validRunUser } from "./script";

describe("splitArgs", () => {
  it("공백으로 나누고 따옴표 안은 한 값", () => {
    expect(splitArgs(`a "b c"  'd e' f`)).toEqual(["a", "b c", "d e", "f"]);
  });
  it("명령처럼 보이는 글자도 그냥 값이다", () => {
    expect(splitArgs(`"sudo ls -al /etc/passwd" '$(id)' x;y`)).toEqual(["sudo ls -al /etc/passwd", "$(id)", "x;y"]);
  });
  it("빈 따옴표는 빈 값, 백슬래시는 다음 글자를 그대로", () => {
    expect(splitArgs(String.raw`"" a\ b "q\"x"`)).toEqual(["", "a b", 'q"x']);
  });
  it("따옴표를 닫지 않으면 null", () => {
    expect(splitArgs(`"abc`)).toBeNull();
    expect(splitArgs("")).toEqual([]);
  });
});

describe("validRunUser", () => {
  it("사용자 이름만 받는다", () => {
    expect(validRunUser("root")).toBe(true);
    expect(validRunUser("app-user_1")).toBe(true);
    for (const bad of ["", "-u", "a b", "a;b", "$(id)"]) expect(validRunUser(bad)).toBe(false);
  });
});
