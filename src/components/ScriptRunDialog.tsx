import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, errorText, SCRIPT_MAX, type ScriptRun } from "../lib/api";
import { FILE_DROP_EVENT, pickScriptFile } from "../lib/dialogs";
import { describeSession, type Session } from "../lib/sessions";
import { isScriptFile, splitArgs, validRunUser } from "../lib/script";
import { IconClose, IconFile, IconPlay } from "./Icons";
import { tx } from "../lib/i18n";
import { useEscape } from "../lib/useEscape";

type RunAs = "login" | "root" | "user";

interface Props {
  /** 고를 수 있는 세션(SSH만 보인다) */
  sessions: Session[];
  /** 처음에 골라 둘 세션 */
  initialIds: string[];
  /** 마스터 비밀번호 없이 쓰는 중이면 다시 확인할 비밀번호가 없다 */
  passwordless: boolean;
  onRun: (targets: Session[], run: ScriptRun) => void;
  onClose: () => void;
}

/**
 * 스크립트 바로 실행: 서버에 파일을 올리고 명령으로 실행하던 것을 한 번에 한다.
 * 실행 전에 비밀번호를 반드시 다시 확인한다.
 * - 비밀번호로 로그인하는 서버: 저장된 비밀번호를 쓰지 않고 탭마다 서버 비밀번호를 다시 묻는다.
 * - 키·에이전트로 로그인하는 서버: 여기서 마스터 비밀번호를 다시 입력한다.
 * - sudo로 실행: 서버에서 sudo 비밀번호를 다시 묻는다(sudo -k).
 */
export function ScriptRunDialog({ sessions, initialIds, passwordless, onRun, onClose }: Props) {
  useEscape(onClose);
  const ssh = useMemo(() => sessions.filter((s) => s.kind === "ssh"), [sessions]);
  const [picked, setPicked] = useState(() => new Set(initialIds.filter((id) => ssh.some((s) => s.id === id))));
  const [name, setName] = useState("script.sh");
  const [body, setBody] = useState("");
  const [argText, setArgText] = useState("");
  const [dir, setDir] = useState(() => {
    const first = ssh.find((s) => initialIds.includes(s.id));
    return first?.cwd?.trim() ?? "";
  });
  const [runAs, setRunAs] = useState<RunAs>("login");
  const [runUser, setRunUser] = useState("");
  const [master, setMaster] = useState("");
  const [prodOk, setProdOk] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const targets = ssh.filter((s) => picked.has(s.id));
  const args = splitArgs(argText);
  const keyTargets = targets.filter((s) => s.auth === "key" || s.auth === "agent");
  const pwTargets = targets.filter((s) => (s.auth ?? "password") === "password");
  const needMaster = keyTargets.length > 0 && !passwordless;
  const prod = targets.filter((s) => s.color === "red");
  const size = new TextEncoder().encode(body).length;

  // 파일을 고르거나 끌어다 놓으면 내용을 편집기에 넣는다.
  const load = async (path: string) => {
    setError("");
    if (!isScriptFile(path)) return setError(tx(".sh 파일이나 .txt 파일만 넣을 수 있습니다."));
    try {
      const f = await api.scriptReadFile(path);
      setBody(f.body);
      setName(f.name);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const on = (e: Event) => {
      const paths = (e as CustomEvent<string[]>).detail;
      if (paths?.length) void loadRef.current(paths[0]);
    };
    el.addEventListener(FILE_DROP_EVENT, on);
    return () => el.removeEventListener(FILE_DROP_EVENT, on);
  }, []);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (targets.length === 0) return setError(tx("실행할 서버를 고르세요."));
    if (!body.trim()) return setError(tx("스크립트를 쓰거나 .sh·.txt 파일을 끌어다 놓으세요."));
    if (size > SCRIPT_MAX) return setError(tx("스크립트가 너무 큽니다(최대 {0}KB).", SCRIPT_MAX / 1024));
    if (!args) return setError(tx("arguments의 따옴표가 닫히지 않았습니다."));
    const sudoUser = runAs === "root" ? "root" : runAs === "user" ? runUser.trim() : undefined;
    if (runAs === "user" && !validRunUser(sudoUser ?? "")) return setError(tx("실행할 사용자 이름을 확인하세요."));
    if (prod.length && !prodOk) return setError(tx("운영 서버에서 실행하는 것을 확인해 주세요."));
    setBusy(true);
    try {
      if (needMaster) await api.vaultVerifyPassword(master);
      onRun(targets, { name: name.trim() || "script.sh", body, args, dir: dir.trim() || undefined, sudoUser });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog script-dialog" role="dialog" aria-labelledby="run-title" onSubmit={submit}>
        <div className="dialog-head">
          <h2 id="run-title">{tx("스크립트 실행")}</h2>
          <button type="button" className="icon-btn ghost" aria-label={tx("닫기")} onClick={onClose}>
            <IconClose />
          </button>
        </div>
        <div className="dialog-body">
          <div className="field">
            <span>{tx("실행할 서버")} ({targets.length})</span>
            <div className="script-targets" role="group" aria-label={tx("실행할 서버")}>
              {ssh.length === 0 && <p className="hint">{tx("SSH 세션이 없습니다.")}</p>}
              {ssh.map((s) => (
                <label key={s.id} className={`check script-target${s.color ? ` env-row env-${s.color}` : ""}`}>
                  <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
                  <span className="meta">
                    <span className="name">{s.name}</span>
                    <span className="sub">{describeSession(s)}</span>
                  </span>
                  <span className="badge">{s.auth === "key" ? tx("키") : s.auth === "agent" ? tx("에이전트") : tx("비밀번호")}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="field">
            <div className="script-head">
              <span className="field-label">{tx("스크립트")}</span>
              <input className="input mono script-name" aria-label={tx("파일 이름")} value={name} onChange={(e) => setName(e.target.value)} />
              <button type="button" className="btn" onClick={async () => { const p = await pickScriptFile(); if (p) await load(p); }}>
                <IconFile width={13} height={13} />{" "}{tx("파일 열기")}
              </button>
            </div>
            <textarea
              ref={bodyRef}
              data-file-drop
              className="input mono script-body"
              aria-label={tx("스크립트 내용")}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={tx("#!/bin/sh\n여기에 쓰거나 .sh·.txt 파일을 끌어다 놓으세요.")}
              spellCheck={false}
              rows={9}
            />
            <span className={`hint${size > SCRIPT_MAX ? " error" : ""}`}>
              {tx("{0}KB / 최대 {1}KB · 서버 홈 폴더에 나만 읽을 수 있게 올렸다가 실행이 끝나면 지웁니다.", (size / 1024).toFixed(1), SCRIPT_MAX / 1024)}
            </span>
          </div>

          <label className="field">
            <span>arguments</span>
            <input className="input mono" value={argText} onChange={(e) => setArgText(e.target.value)} placeholder={tx('예: deploy "my app" --force')} />
          </label>
          {argText.trim() && (
            <p className="hint script-args" aria-label={tx("스크립트가 받는 값")}>
              {args
                ? args.map((a, i) => (
                    <span key={i} className="arg-chip">
                      <b>${i + 1}</b> {a === "" ? tx("(빈 값)") : a}
                    </span>
                  ))
                : tx("따옴표가 닫히지 않았습니다.")}
            </p>
          )}

          <label className="field">
            <span>{tx("실행 위치")}</span>
            <input className="input mono" value={dir} onChange={(e) => setDir(e.target.value)} placeholder={tx("비우면 홈 폴더 (예: /srv/app, ~/work)")} />
          </label>

          <div className="field" role="radiogroup" aria-label={tx("실행 계정")}>
            <span>{tx("실행 계정")}</span>
            <div className="script-runas">
              <label className="check">
                <input type="radio" name="run-as" checked={runAs === "login"} onChange={() => setRunAs("login")} />
                <span>{tx("접속 계정")}</span>
              </label>
              <label className="check">
                <input type="radio" name="run-as" checked={runAs === "root"} onChange={() => setRunAs("root")} />
                <span>sudo (root)</span>
              </label>
              <label className="check">
                <input type="radio" name="run-as" checked={runAs === "user"} onChange={() => setRunAs("user")} />
                <span>{tx("sudo 다른 사용자")}</span>
              </label>
              {runAs === "user" && <input className="input mono run-user" aria-label={tx("실행할 사용자")} autoFocus value={runUser} onChange={(e) => setRunUser(e.target.value)} placeholder="app" />}
            </div>
          </div>

          <div className="script-confirm">
            <span className="field-label">{tx("비밀번호 다시 확인")}</span>
            {pwTargets.length > 0 && <p className="hint">{tx("비밀번호로 로그인하는 서버 {0}대는 저장된 비밀번호를 쓰지 않고, 열리는 탭마다 서버 비밀번호를 다시 묻습니다.", pwTargets.length)}</p>}
            {runAs !== "login" && <p className="hint">{tx("sudo 비밀번호는 서버에서 반드시 다시 묻습니다(저장된 sudo 인증을 쓰지 않음).")}</p>}
            {needMaster && (
              <label className="field">
                <span>{tx("키·에이전트로 로그인하는 서버 {0}대: 마스터 비밀번호", keyTargets.length)}</span>
                <input className="input" type="password" value={master} onChange={(e) => setMaster(e.target.value)} />
              </label>
            )}
            {keyTargets.length > 0 && passwordless && (
              <p className="hint warn">{tx("마스터 비밀번호 없이 쓰는 중이라, 키·에이전트로 로그인하는 서버는 다시 확인할 비밀번호가 없습니다. sudo로 실행하면 서버에서 비밀번호를 묻습니다.")}</p>
            )}
            {prod.length > 0 && (
              <label className="check prod-ok">
                <input type="checkbox" checked={prodOk} onChange={(e) => setProdOk(e.target.checked)} />
                <span>{tx("운영 서버({0})에서 실행하는 것을 확인했습니다.", prod.map((s) => s.name).join(", "))}</span>
              </label>
            )}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </div>
        <div className="dialog-foot">
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {tx("취소")}
          </button>
          <button className={`btn ${prod.length ? "danger-fill" : "primary"}`} disabled={busy || targets.length === 0 || !body.trim() || (needMaster && !master)}>
            <IconPlay width={12} height={12} />{" "}{tx("실행 ({0}대)", targets.length)}
          </button>
        </div>
      </form>
    </div>
  );
}
