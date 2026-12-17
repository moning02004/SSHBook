// 탭 그룹: 위쪽 막대에 두는 탭 묶음. 사용자가 직접 만들고 이름과 색을 정한다(예: 운영, 작업).
// - 그룹마다 자기 작업 공간(칸 배치와 탭, groups.ts의 Desk)을 따로 가진다.
// - 보고 있는 그룹의 탭만 화면에 보이고, 다른 그룹의 탭은 연결된 채로 뒤에 남는다.
// - 새 탭은 보고 있는 그룹에 열린다. 다른 그룹으로는 끌어다 놓거나 탭 메뉴로 옮긴다.
// (사이드바의 세션 그룹과는 다르다. 그쪽은 저장된 세션을 묶는다.)

import * as desks from "./groups";
import { emptyDesk, type Desk, type SavedTab, type SavedWorkspace } from "./groups";
import { SESSION_COLORS, type SessionColor } from "./sessions";

export interface TabGroup {
  id: string;
  name: string;
  color: SessionColor | null;
  desk: Desk;
}

export interface Board {
  /** 위쪽 막대에 보이는 순서 */
  list: TabGroup[];
  /** 보고 있는 그룹 */
  current: string;
}

export const newBoard = (id: string, name: string): Board => ({ list: [{ id, name, color: null, desk: emptyDesk }], current: id });

/** 보고 있는 그룹 */
export const currentGroup = (b: Board): TabGroup => b.list.find((g) => g.id === b.current) ?? b.list[0];

/** 그룹의 탭(칸 순서대로) */
export const tabsIn = (g: TabGroup): string[] => desks.allTabs(g.desk);

/** 모든 그룹의 탭 */
export const allBoardTabs = (b: Board): string[] => b.list.flatMap(tabsIn);

/** 이 탭이 있는 그룹 */
export const groupWithTab = (b: Board, paneId: string): TabGroup | null => b.list.find((g) => tabsIn(g).includes(paneId)) ?? null;

/** groupId 그룹의 작업 공간을 바꾼다. 바뀐 것이 없으면 b를 그대로 돌려준다. */
export function mapDesk(b: Board, groupId: string, f: (d: Desk) => Desk): Board {
  let changed = false;
  const list = b.list.map((g) => {
    if (g.id !== groupId) return g;
    const desk = f(g.desk);
    if (desk === g.desk) return g;
    changed = true;
    return { ...g, desk };
  });
  return changed ? { ...b, list } : b;
}

export const showGroup = (b: Board, id: string): Board => (b.current !== id && b.list.some((g) => g.id === id) ? { ...b, current: id } : b);

/** 아직 안 쓴 기본 이름("탭 그룹 2" 등). nameOf(n)이 n번째 이름을 만든다. */
export function nextName(b: Board, nameOf: (n: number) => string): string {
  const used = new Set(b.list.map((g) => g.name));
  let n = 1;
  while (used.has(nameOf(n))) n++;
  return nameOf(n);
}

/** 새 빈 그룹을 맨 끝에 만든다. show면 그 그룹을 보여 준다. */
export function addGroup(b: Board, id: string, name: string, show: boolean): Board {
  return { list: [...b.list, { id, name, color: null, desk: emptyDesk }], current: show ? id : b.current };
}

const patch = (b: Board, id: string, p: Partial<TabGroup>): Board => ({ ...b, list: b.list.map((g) => (g.id === id ? { ...g, ...p } : g)) });

/** 이름을 바꾼다. 빈 이름이면 그대로 둔다. */
export function renameGroup(b: Board, id: string, name: string): Board {
  const n = name.trim();
  const g = b.list.find((x) => x.id === id);
  return n && g && g.name !== n ? patch(b, id, { name: n }) : b;
}

export function recolorGroup(b: Board, id: string, color: SessionColor | null): Board {
  const g = b.list.find((x) => x.id === id);
  return g && g.color !== color ? patch(b, id, { color }) : b;
}

/** id 그룹을 before 그룹 앞으로 옮긴다(before가 null이면 맨 끝). 바뀐 것이 없으면 b를 그대로 돌려준다. */
export function moveGroup(b: Board, id: string, before: string | null): Board {
  const g = b.list.find((x) => x.id === id);
  if (!g || before === id) return b;
  const rest = b.list.filter((x) => x.id !== id);
  const at = before === null ? rest.length : rest.findIndex((x) => x.id === before);
  if (at < 0) return b;
  const list = [...rest.slice(0, at), g, ...rest.slice(at)];
  return list.every((x, i) => x === b.list[i]) ? b : { ...b, list };
}

/**
 * 그룹을 없앤다(그 그룹의 탭은 먼저 닫아 둔다). 보던 그룹이면 오른쪽(없으면 왼쪽) 그룹을 보여 준다.
 * 마지막 하나는 없애지 않는다.
 */
export function removeGroup(b: Board, id: string): Board {
  const i = b.list.findIndex((g) => g.id === id);
  if (i < 0 || b.list.length === 1) return b;
  const list = b.list.filter((g) => g.id !== id);
  return { list, current: b.current === id ? list[Math.min(i, list.length - 1)].id : b.current };
}

/** 어느 그룹에 있든 이 탭들을 뺀다(탭을 닫을 때). */
export function closeTabsEverywhere(b: Board, ids: string[]): Board {
  let out = b;
  for (const g of b.list) {
    const tabs = tabsIn(g);
    const mine = ids.filter((t) => tabs.includes(t));
    if (mine.length) out = mapDesk(out, g.id, (d) => desks.closeTabs(d, mine));
  }
  return out;
}

/**
 * 탭들을 다른 그룹으로 옮긴다(연결은 그대로). 그 그룹에서 지금 칸의 맨 끝에 붙고 show 탭(없으면 첫 탭)이 보인다.
 * 그 그룹이 비어 있었으면 cellId로 새 칸을 만든다.
 * 보던 그룹이 옮기느라 비면 옮긴 탭을 따라 그 그룹을 보여 준다.
 */
export function moveTabsToGroup(b: Board, ids: string[], targetId: string, cellId: string, show?: string): Board {
  if (!b.list.some((g) => g.id === targetId)) return b;
  const moving = ids.filter((t) => {
    const from = groupWithTab(b, t);
    return !!from && from.id !== targetId;
  });
  if (!moving.length) return b;
  let out = closeTabsEverywhere(b, moving);
  out = mapDesk(out, targetId, (d) => {
    let next = moving.reduce((acc, t) => desks.addTab(acc, t, cellId), d);
    next = desks.activate(next, show && moving.includes(show) ? show : moving[0]);
    // 다른 칸을 크게 보던 중이면 옮긴 탭이 가려지지 않게 크게 보기를 푼다.
    return next.zoomed && next.zoomed !== next.activeGroup ? { ...next, zoomed: null } : next;
  });
  return currentGroup(out).desk.root ? out : showGroup(out, targetId);
}

// ---- 저장·복원 ----
// 작업 공간(groups.ts)과 같이 비밀 정보 없이 이름·색과 그룹마다의 배치만 이 PC에 둔다.

export interface SavedTabGroup {
  name: string;
  color?: SessionColor | null;
  /** 탭이 없는 그룹은 null */
  desk: SavedWorkspace | null;
}

export interface SavedBoard {
  v: 2;
  groups: SavedTabGroup[];
  /** 보고 있던 그룹의 자리(0부터) */
  current: number;
}

/** 저장할 것이 없으면(그룹 하나에 탭도 없음) null */
export function saveBoard(b: Board, tabInfo: (paneId: string) => SavedTab | null): SavedBoard | null {
  const groups: SavedTabGroup[] = b.list.map((g) => ({ name: g.name, ...(g.color ? { color: g.color } : {}), desk: desks.saveWorkspace(g.desk, tabInfo) }));
  if (groups.length === 1 && !groups[0].desk) return null;
  return { v: 2, groups, current: Math.max(0, b.list.findIndex((g) => g.id === b.current)) };
}

const colorOf = (c: unknown): SessionColor | null => (SESSION_COLORS as readonly unknown[]).includes(c) ? (c as SessionColor) : null;

/**
 * 저장해 둔 탭 그룹을 다시 만든다. 예전 형식(v1: 작업 공간 하나)은 그룹 하나로 읽는다.
 * 지워진 세션의 탭은 빠진다. 다시 만들 것이 없으면(그룹 하나에 탭도 없음) null.
 * 돌려준 opened는 새 터미널 id → 그 탭 정보(다시 연결할 세션).
 */
export function restoreBoard(
  saved: unknown,
  sessionExists: (id: string) => boolean,
  newId: () => string,
  nameOf: (n: number) => string,
): { board: Board; opened: [string, SavedTab][] } | null {
  const s = saved as { v?: unknown; groups?: unknown; current?: unknown } | null;
  const groups: SavedTabGroup[] | null =
    s?.v === 1 ? [{ name: nameOf(1), desk: s as SavedWorkspace }] : s?.v === 2 && Array.isArray(s.groups) ? (s.groups as SavedTabGroup[]) : null;
  if (!groups?.length) return null;
  const opened: [string, SavedTab][] = [];
  const list: TabGroup[] = groups.map((g, i) => {
    const r = g?.desk ? desks.restoreWorkspace(g.desk, sessionExists, newId) : { desk: emptyDesk, opened: [] };
    opened.push(...r.opened);
    const name = typeof g?.name === "string" && g.name.trim() ? g.name.trim() : nameOf(i + 1);
    return { id: newId(), name, color: colorOf(g?.color), desk: r.desk };
  });
  if (list.length === 1 && !opened.length) return null;
  const at = Math.min(Math.max(0, Math.trunc(Number(s?.current)) || 0), list.length - 1);
  return { board: { list, current: list[at].id }, opened };
}
