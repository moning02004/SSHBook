import { useRef, useState, type MouseEvent } from "react";
import { tx } from "../lib/i18n";
import { tabsIn, type Board } from "../lib/tabGroups";
import { IconPlus } from "./Icons";

interface Props {
  board: Board;
  /** 이름을 고치는 중인 그룹 */
  renaming: string | null;
  /** 탭을 끄는 동안 놓을 곳: 그룹 id, 새 그룹이면 "new" */
  dropTarget: string | null;
  /** 방금 탭을 받은 그룹(잠깐 반짝인다) */
  flash: string | null;
  onShow: (id: string) => void;
  onAdd: () => void;
  onRenameStart: (id: string) => void;
  /** name이 null이면 고치기 취소. byKey: Enter·Esc로 끝냈는지(다른 곳을 눌러 끝냈으면 false) */
  onRename: (id: string, name: string | null, byKey: boolean) => void;
  onMenu: (id: string, x: number, y: number) => void;
  /** 그룹을 before 앞으로(null이면 맨 끝으로) 옮긴다 */
  onMove: (id: string, before: string | null) => void;
}

/** 마우스가 이만큼 움직여야 끌기로 본다(그냥 누르기와 구분) */
const DRAG_START_PX = 5;

/**
 * 위쪽 막대의 탭 그룹 줄. 그룹이 하나뿐이면 '탭 그룹' 버튼만 보인다.
 * 누르면 그 그룹을 보여 주고, 끌면 순서를 바꾼다. 탭을 그룹 이름(또는 +)에 끌어다 놓으면 그 그룹으로 옮긴다.
 */
export function TabGroupBar({ board, renaming, dropTarget, flash, onShow, onAdd, onRenameStart, onRename, onMenu, onMove }: Props) {
  const many = board.list.length > 1;
  const listRef = useRef<HTMLDivElement>(null);
  /** 끌고 있는 그룹과 놓을 자리(before: 그 그룹 앞, null: 맨 끝) */
  const [moving, setMoving] = useState<{ id: string; before: string | null } | null>(null);
  const swallowClick = useRef(false);

  const startMove = (e: MouseEvent, id: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("input")) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let active = false;
    let before: string | null = null;
    const move = (ev: globalThis.MouseEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_START_PX) return;
        active = true;
        document.body.classList.add("dragging-tgroup");
      }
      const chips = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-tgroup-id]") ?? [])];
      const next = chips.find((c) => {
        const r = c.getBoundingClientRect();
        return ev.clientX < r.left + r.width / 2;
      });
      before = next ? next.dataset.tgroupId! : null;
      setMoving({ id, before });
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("dragging-tgroup");
      if (!active) return;
      // 끌어서 놓은 것은 누르기(그룹 보기)로 치지 않는다.
      swallowClick.current = true;
      setTimeout(() => (swallowClick.current = false));
      setMoving(null);
      onMove(id, before);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  // 놓아도 순서가 그대로인 자리에는 표시하지 않는다.
  const order = board.list.map((g) => g.id);
  const at = moving ? order.indexOf(moving.id) : -1;
  const shownBefore = moving && moving.before !== moving.id && moving.before !== (order[at + 1] ?? null) ? moving.before : undefined;

  return (
    <div className="tgroups">
      {many && (
        <div ref={listRef} className="tgroup-list" role="tablist" aria-label={tx("탭 그룹")}>
          {board.list.map((g, i) => {
            const n = tabsIn(g).length;
            const selected = g.id === board.current;
            const cls = [
              "tgroup",
              selected ? "selected" : "",
              g.color ? `env env-${g.color}` : "",
              dropTarget === g.id ? "drop-into" : "",
              flash === g.id ? "flash" : "",
              moving?.id === g.id ? "drag-source" : "",
              shownBefore === g.id ? "drop-before" : "",
              shownBefore === null && i === board.list.length - 1 ? "drop-after" : "",
            ]
              .filter(Boolean)
              .join(" ");
            const label = tx("{0} · 탭 {1}개", g.name, n);
            return (
              <div
                key={g.id}
                className={cls}
                data-tgroup-id={g.id}
                onMouseDown={(e) => startMove(e, g.id)}
                onDoubleClick={(e) => {
                  if ((e.target as HTMLElement).closest("input")) return;
                  onRenameStart(g.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onMenu(g.id, e.clientX, e.clientY);
                }}
              >
                {renaming === g.id ? (
                  <input
                    className="tgroup-rename"
                    aria-label={tx("탭 그룹 이름")}
                    autoFocus
                    maxLength={40}
                    defaultValue={g.name}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") onRename(g.id, e.currentTarget.value, true);
                      if (e.key === "Escape") onRename(g.id, null, true);
                    }}
                    onBlur={(e) => onRename(g.id, e.currentTarget.value, false)}
                  />
                ) : (
                  <button
                    role="tab"
                    aria-selected={selected}
                    aria-label={label}
                    title={tx("{0} · 더블클릭해 이름 바꾸기 · 오른쪽 클릭으로 색과 닫기", label)}
                    className="tgroup-label"
                    onClick={() => !swallowClick.current && onShow(g.id)}
                  >
                    {g.color && <span className="tgroup-dot" aria-hidden />}
                    <span className="t">{g.name}</span>
                    <span className="n" aria-hidden>
                      {n}
                    </span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <button
        className={`tgroup-add${many ? "" : " wide"}${dropTarget === "new" ? " drop-into" : ""}`}
        data-tgroup-new
        aria-label={tx("새 탭 그룹")}
        title={tx("새 탭 그룹 · 탭을 여기에 끌어다 놓으면 그 탭으로 만듭니다")}
        onClick={onAdd}
      >
        <IconPlus width={13} height={13} />
        {!many && <span>{tx("탭 그룹")}</span>}
      </button>
    </div>
  );
}
