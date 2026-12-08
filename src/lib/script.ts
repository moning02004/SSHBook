// 스크립트 바로 실행: arguments 입력을 셸처럼 나눈다.
// 나눈 값은 하나씩 작은따옴표로 감싸서 서버에 넘기므로, 어떤 글자든 명령으로 해석되지 않는다.

/**
 * 공백으로 나누고, "..." · '...' 안의 공백은 한 값으로 묶는다. \는 다음 글자를 그대로 둔다(작은따옴표 안 제외).
 * 따옴표를 닫지 않았으면 null.
 */
export function splitArgs(text: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
      continue;
    }
    if (c === "\\" && i + 1 < text.length && (quote === null || text[i + 1] === '"' || text[i + 1] === "\\")) {
      cur += text[++i];
      has = true;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (quote) return null;
  if (has) out.push(cur);
  return out;
}

/** sudo로 실행할 사용자 이름으로 쓸 수 있는지(Rust 쪽 ScriptRun::check와 같은 규칙) */
export const validRunUser = (u: string) => u.length > 0 && u.length <= 32 && !u.startsWith("-") && /^[A-Za-z0-9_.-]+$/.test(u);

/** 끌어다 놓거나 고를 수 있는 파일 */
export const isScriptFile = (path: string) => /\.(sh|txt)$/i.test(path);
