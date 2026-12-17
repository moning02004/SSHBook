import { describe, expect, it } from "vitest";
import { addTab, allTabs, emptyDesk, groupOrder, saveWorkspace, splitWith, toggleZoom, type Desk } from "./groups";
import {
  addGroup,
  allBoardTabs,
  closeTabsEverywhere,
  currentGroup,
  groupWithTab,
  mapDesk,
  moveGroup,
  moveTabsToGroup,
  newBoard,
  nextName,
  recolorGroup,
  removeGroup,
  renameGroup,
  restoreBoard,
  saveBoard,
  showGroup,
  tabsIn,
  type Board,
} from "./tabGroups";

const nameOf = (n: number) => `탭 그룹 ${n}`;
const withTabs = (ids: string[], cell: string): Desk => ids.reduce((d, id) => addTab(d, id, cell), emptyDesk);

/** A(보는 중): 칸 c1에 a b · B: 칸 c2에 x */
function twoGroups(): Board {
  let b = newBoard("A", nameOf(1));
  b = mapDesk(b, "A", () => withTabs(["a", "b"], "c1"));
  b = addGroup(b, "B", "운영", false);
  return mapDesk(b, "B", () => withTabs(["x"], "c2"));
}

const ids = (b: Board) => b.list.map((g) => g.id);

describe("tab groups", () => {
  it("starts with one empty group and adds groups at the end, showing them only when asked", () => {
    let b = newBoard("A", nameOf(1));
    expect(currentGroup(b).name).toBe("탭 그룹 1");
    expect(allBoardTabs(b)).toEqual([]);
    b = addGroup(b, "B", nextName(b, nameOf), false);
    expect(b.list.map((g) => g.name)).toEqual(["탭 그룹 1", "탭 그룹 2"]);
    expect(b.current).toBe("A");
    b = addGroup(b, "C", nextName(b, nameOf), true);
    expect(b.current).toBe("C");
    expect(currentGroup(b).desk).toBe(emptyDesk);
  });

  it("gives the first unused default name", () => {
    let b = renameGroup(newBoard("A", nameOf(1)), "A", "운영");
    expect(nextName(b, nameOf)).toBe("탭 그룹 1");
    b = addGroup(b, "B", nameOf(2), false);
    expect(nextName(b, nameOf)).toBe("탭 그룹 1");
    b = addGroup(b, "C", nameOf(1), false);
    expect(nextName(b, nameOf)).toBe("탭 그룹 3");
  });

  it("keeps the same board when nothing changes", () => {
    const b = twoGroups();
    expect(mapDesk(b, "A", (d) => d)).toBe(b);
    expect(showGroup(b, "A")).toBe(b);
    expect(showGroup(b, "nope")).toBe(b);
    expect(renameGroup(b, "B", "  ")).toBe(b);
    expect(renameGroup(b, "B", "운영")).toBe(b);
    expect(recolorGroup(b, "B", null)).toBe(b);
    expect(moveGroup(b, "A", "B")).toBe(b);
    expect(moveGroup(b, "B", null)).toBe(b);
    expect(moveGroup(b, "A", "A")).toBe(b);
  });

  it("renames with trimmed text, recolors and reorders", () => {
    let b = renameGroup(twoGroups(), "A", "  작업 ");
    expect(b.list[0].name).toBe("작업");
    b = recolorGroup(b, "B", "red");
    expect(b.list[1].color).toBe("red");
    b = moveGroup(b, "B", "A");
    expect(ids(b)).toEqual(["B", "A"]);
    b = moveGroup(b, "B", null);
    expect(ids(b)).toEqual(["A", "B"]);
  });

  it("finds which group holds a tab", () => {
    const b = twoGroups();
    expect(groupWithTab(b, "x")?.id).toBe("B");
    expect(groupWithTab(b, "a")?.id).toBe("A");
    expect(groupWithTab(b, "zz")).toBeNull();
    expect(allBoardTabs(b)).toEqual(["a", "b", "x"]);
  });

  it("moves tabs to another group without switching, and appends them to that group's current cell", () => {
    let b = moveTabsToGroup(twoGroups(), ["a"], "B", "new-cell");
    expect(b.current).toBe("A");
    expect(tabsIn(b.list[0])).toEqual(["b"]);
    const target = b.list[1].desk;
    expect(groupOrder(target)).toEqual(["c2"]);
    expect(target.groups.c2.tabs).toEqual(["x", "a"]);
    expect(target.groups.c2.active).toBe("a");
    // 이미 그 그룹에 있는 탭이나 없는 그룹이면 그대로
    expect(moveTabsToGroup(b, ["x"], "B", "n")).toBe(b);
    expect(moveTabsToGroup(b, ["b"], "nope", "n")).toBe(b);
    // 묶음째 옮기면 보이던 탭(show)을 계속 보여 준다
    b = moveTabsToGroup(twoGroups(), ["a", "b"], "B", "n", "b");
    expect(b.list[1].desk.groups.c2.tabs).toEqual(["x", "a", "b"]);
    expect(b.list[1].desk.groups.c2.active).toBe("b");
  });

  it("makes a cell in an empty group, and follows the tabs when the shown group becomes empty", () => {
    let b = addGroup(twoGroups(), "C", "빈 그룹", false);
    b = moveTabsToGroup(b, ["b"], "C", "cell-c");
    expect(groupOrder(b.list[2].desk)).toEqual(["cell-c"]);
    expect(b.current).toBe("A");
    b = moveTabsToGroup(b, ["a"], "C", "unused");
    expect(b.list[0].desk).toEqual(emptyDesk);
    expect(b.current).toBe("C");
    expect(b.list[2].desk.groups["cell-c"].tabs).toEqual(["b", "a"]);
  });

  it("stops zooming another cell so the moved tab is not hidden", () => {
    let b = twoGroups();
    b = mapDesk(b, "B", (d) => toggleZoom(splitWith(d, "c2", "right", "y", "c3"), "c2"));
    b = mapDesk(b, "B", (d) => ({ ...d, activeGroup: "c3" }));
    b = moveTabsToGroup(b, ["a"], "B", "n");
    const d = b.list[1].desk;
    expect(d.groups.c3.tabs).toEqual(["y", "a"]);
    expect(d.zoomed).toBeNull();
  });

  it("closes tabs wherever they are", () => {
    const b = closeTabsEverywhere(twoGroups(), ["b", "x"]);
    expect(tabsIn(b.list[0])).toEqual(["a"]);
    expect(b.list[1].desk).toEqual(emptyDesk);
    expect(b.list.length).toBe(2);
  });

  it("removes a group and shows the one to its right (or left), but never the last one", () => {
    let b = addGroup(twoGroups(), "C", "c", false);
    b = showGroup(b, "B");
    b = removeGroup(b, "B");
    expect(ids(b)).toEqual(["A", "C"]);
    expect(b.current).toBe("C");
    b = removeGroup(b, "C");
    expect(b.current).toBe("A");
    expect(removeGroup(b, "A")).toBe(b);
    // 보고 있지 않은 그룹을 없애면 보던 그룹 그대로
    const c = removeGroup(twoGroups(), "B");
    expect(c.current).toBe("A");
  });
});

describe("saving tab groups", () => {
  const info = (id: string) => ({ sessionId: id.startsWith("local") ? null : `s-${id}` });
  let n = 0;
  const fresh = () => `id${++n}`;

  it("saves nothing for a single empty group", () => {
    expect(saveBoard(newBoard("A", nameOf(1)), info)).toBeNull();
  });

  it("restores names, colors, tabs and the shown group", () => {
    let b = recolorGroup(renameGroup(twoGroups(), "A", "작업"), "B", "red");
    b = addGroup(b, "C", "빈 그룹", true);
    const saved = JSON.parse(JSON.stringify(saveBoard(b, info)));
    expect(saved.v).toBe(2);
    expect(saved.current).toBe(2);
    expect(saved.groups[2].desk).toBeNull();

    const r = restoreBoard(saved, () => true, fresh, nameOf)!;
    expect(r.board.list.map((g) => [g.name, g.color, allTabs(g.desk).length])).toEqual([
      ["작업", null, 2],
      ["운영", "red", 1],
      ["빈 그룹", null, 0],
    ]);
    expect(r.board.current).toBe(r.board.list[2].id);
    expect(r.opened.map(([, t]) => t.sessionId)).toEqual(["s-a", "s-b", "s-x"]);
    // 다시 만든 탭 id가 그룹의 탭이다
    expect(r.opened.map(([id]) => id)).toEqual(allBoardTabs(r.board));
  });

  it("drops tabs of deleted sessions, bad colors and broken names", () => {
    const saved = {
      v: 2,
      current: 9,
      groups: [
        { name: " ", color: "pink", desk: saveWorkspace(withTabs(["a", "b"], "c1"), info) },
        { name: "운영", desk: saveWorkspace(withTabs(["x"], "c2"), info) },
      ],
    };
    const r = restoreBoard(saved, (id) => id !== "s-x", fresh, nameOf)!;
    expect(r.board.list.map((g) => [g.name, g.color])).toEqual([
      ["탭 그룹 1", null],
      ["운영", null],
    ]);
    expect(r.board.list[1].desk).toEqual(emptyDesk);
    expect(r.board.current).toBe(r.board.list[1].id);
  });

  it("reads the old single-workspace format as one group", () => {
    const old = saveWorkspace(withTabs(["a", "local1"], "c1"), info)!;
    const r = restoreBoard(JSON.parse(JSON.stringify(old)), () => true, fresh, nameOf)!;
    expect(r.board.list).toHaveLength(1);
    expect(r.board.list[0].name).toBe("탭 그룹 1");
    expect(r.opened.map(([, t]) => t.sessionId)).toEqual(["s-a", null]);
  });

  it("restores nothing when there is nothing to show", () => {
    expect(restoreBoard(null, () => true, fresh, nameOf)).toBeNull();
    expect(restoreBoard({ v: 3 }, () => true, fresh, nameOf)).toBeNull();
    expect(restoreBoard({ v: 2, groups: [] }, () => true, fresh, nameOf)).toBeNull();
    expect(restoreBoard({ v: 2, current: 0, groups: [{ name: "작업", desk: null }] }, () => true, fresh, nameOf)).toBeNull();
    // 세션이 모두 지워졌어도 그룹이 여럿이면 그룹은 남긴다
    const two = { v: 2, current: 0, groups: [{ name: "작업", desk: null }, { name: "운영", desk: null }] };
    expect(restoreBoard(two, () => true, fresh, nameOf)?.board.list.map((g) => g.name)).toEqual(["작업", "운영"]);
  });
});
