// 프론트엔드가 Rust 백엔드에 요청하는 모든 경로.
// 비밀번호·개인 키는 Rust 쪽 보관함에만 있고, 여기로는 "있음/없음" 정도만 돌아온다.
// Tauri 밖(브라우저에서 npm run dev)에서는 화면 확인용 가짜 백엔드를 쓴다.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Group, Session, SessionColor, Snippet } from "./sessions";
import { translateBackend, tx, type Language } from "./i18n";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface VaultStatus {
  exists: boolean;
  unlocked: boolean;
  path: string;
  /** 마스터 비밀번호 없이 쓰는 중(이 PC의 열쇠 파일로 연다) */
  passwordless: boolean;
}

export interface RemoteEntry {
  name: string;
  isDir: boolean;
  isLink: boolean;
  size: number;
  mtime: number | null;
}

export interface RemoteListing {
  path: string;
  entries: RemoteEntry[];
}

/** 보관함에 저장된 서버 키 */
export interface KnownHost {
  hostId: string;
  algorithm: string;
  fingerprint: string;
}

export interface VaultBackup {
  path: string;
  /** 유닉스 시각(초) */
  modified: number;
  size: number;
}

/** 파일 전송 진행률 */
export interface SftpProgress {
  transferId: string;
  done: number;
  total: number;
  /** 지금 옮기는 파일(상대 경로) */
  file: string;
  filesDone: number;
  filesTotal: number;
}

/** 취소했을 때의 오류 문구(백엔드 sftp::CANCELLED와 같다) */
export const TRANSFER_CANCELLED = tx("전송을 취소했습니다.");

export interface TermLatency {
  id: string;
  ms: number;
}

/** 세션을 저장할 때 함께 보내는 비밀 정보. 비워 둔 항목은 기존 값을 유지한다. */
export interface SecretInput {
  password?: string;
  passphrase?: string;
  /** true면 session.keyPath 파일을 읽어 보관함 안으로 가져온다 */
  importKey?: boolean;
  /** true면 해당 세션의 비밀 정보를 지운다 */
  clear?: boolean;
  /** true면 키 암호만 지운다 */
  clearPassphrase?: boolean;
}

export interface TermData {
  id: string;
  data: string; // base64
}
export interface TermExit {
  id: string;
  code: number | null;
}

/** 저장된 값이 없거나 틀렸을 때 터미널에서 다시 물어본 값. 저장하지 않는다. */
/** 스크립트 바로 실행(SSH). 인자는 하나씩 그대로 스크립트에 넘어간다. */
export interface ScriptRun {
  name: string;
  body: string;
  args: string[];
  /** 실행할 폴더(비우면 홈) */
  dir?: string;
  /** 비우면 접속 계정으로, 있으면 sudo로 그 사용자로(sudo 비밀번호를 반드시 다시 묻는다) */
  sudoUser?: string;
}

export const SCRIPT_MAX = 256 * 1024;

export interface OpenOptions {
  /** 세션에 사용자가 비어 있을 때 터미널에서 물어본 값 */
  user?: string;
  password?: string;
  passphrase?: string;
  /** 접속 중 서버가 묻는 OTP 같은 질문을 이 창으로 돌려받기 위한 표시 */
  promptKey?: string;
  /** 세션 없이 여는 로컬 셸의 셸 명령(설정의 기본 로컬 셸). 비우면 OS 기본 */
  shell?: string;
  /** 셸 대신 실행할 스크립트. 저장된 비밀번호는 쓰지 않고 다시 묻는다 */
  script?: ScriptRun;
}

/** 이 PC에서 고를 수 있는 셸 */
/** 다른 보관함을 더한 결과 */
export interface MergeResult {
  sessions: number;
  /** 이미 있어서 건너뛴 세션 */
  skipped: number;
  /** 이미 있던 세션 이름 */
  skippedNames: string[];
  groups: number;
  snippets: number;
  hosts: number;
  appSettings: string | null;
}

export interface ShellChoice {
  label: string;
  /** 셸 칸에 넣는 명령(인자 포함, 예: wsl.exe -d Ubuntu) */
  command: string;
}

/** 접속 중 서버의 질문(keyboard-interactive). 문구는 제어 문자를 뺀 값이다. */
export interface AuthPrompt {
  key: string;
  id: string;
  name: string;
  instructions: string;
  prompts: { text: string; echo: boolean }[];
}

/** ~/.ssh/config의 호스트 */
export interface ConfigHost {
  alias: string;
  host: string;
  port: number;
  user: string | null;
  identityFile: string | null;
  proxyJump: string | null;
}

/** 처음 보는 서버(또는 키가 바뀐 서버)의 호스트 키 */
export interface HostKeyPrompt {
  kind: "unknown" | "changed";
  hostId: string;
  algorithm: string;
  fingerprint: string;
}

export interface AskPrompt {
  kind: "user" | "password" | "passphrase";
  message: string;
}

/** termOpen 오류 중 사용자 응답이 필요한 것을 골라낸다. */
export function parseOpenError(e: unknown): { hostKey: HostKeyPrompt } | { ask: AskPrompt } | { text: string } {
  const s = errorText(e);
  try {
    if (s.startsWith("hostkey:")) return { hostKey: JSON.parse(s.slice(8)) };
    if (s.startsWith("ask:")) {
      const ask: AskPrompt = JSON.parse(s.slice(4));
      return { ask: { ...ask, message: translateBackend(ask.message) } };
    }
  } catch {
    // 형식이 깨졌으면 그냥 글자로 보여 준다.
  }
  return { text: s };
}

export type SecretUpdate = "updated" | "unchanged" | "none" | "skip";

export interface Backend {
  vaultStatus(): Promise<VaultStatus>;
  vaultCreate(password: string): Promise<void>;
  vaultUnlock(password: string): Promise<void>;
  /** 마스터 비밀번호 없이 쓰는 경우 열쇠 파일로 연다 */
  vaultUnlockAuto(): Promise<void>;
  vaultDisablePassword(password: string): Promise<void>;
  vaultEnablePassword(password: string): Promise<void>;
  vaultLock(): Promise<void>;
  vaultChangePassword(oldPassword: string, newPassword: string): Promise<void>;
  /** password: 마스터 비밀번호 없이 쓰는 중일 때 내보낼 파일의 비밀번호 */
  /** 보관함(세션·그룹·키)과 앱 설정(appSettings, JSON)을 한 파일로 내보낸다 */
  vaultExport(dest: string, password?: string, appSettings?: string): Promise<void>;
  /** 가져온 파일에 들어 있던 앱 설정을 한 번 꺼낸다(없으면 null) */
  vaultTakeAppSettings(): Promise<string | null>;
  /** 마스터 비밀번호를 다시 확인한다(비밀번호 없이 쓰는 중이면 그냥 통과) */
  vaultVerifyPassword(password: string): Promise<void>;
  /** 실행할 스크립트 파일(.sh·.txt)을 읽는다 */
  scriptReadFile(path: string): Promise<{ name: string; body: string }>;
  /** 다른 보관함 파일의 내용을 지금 보관함에 더한다 */
  vaultMerge(src: string, password: string): Promise<MergeResult>;
  vaultImport(src: string, password: string): Promise<void>;
  /** 보관함 자동 백업 목록(새것부터) */
  vaultBackups(): Promise<VaultBackup[]>;
  /** 백업으로 되돌린다. 그 백업 때의 마스터 비밀번호가 필요하다 */
  vaultRestore(backup: string, password: string): Promise<void>;
  /** 진단 로그에 남긴다(비밀 정보는 넣지 않는다) */
  appLog(level: "info" | "warn" | "error", message: string): Promise<void>;
  sessionsList(): Promise<Session[]>;
  sessionSave(session: Session, secret?: SecretInput): Promise<Session>;
  sessionDelete(id: string): Promise<void>;
  /** 같은 설정(저장된 비밀번호·키 포함)으로 "이름 복사" 세션을 만든다 */
  sessionDuplicate(id: string): Promise<Session>;
  /**
   * 다시 입력한 비밀번호·키 암호로 붙었을 때 보관함에 반영한다. 저장된 값이 있으면 바꾸고, 없으면 add일 때만 넣는다.
   * updated: 바꿈·넣음 · unchanged: 같은 값 · none: 저장된 값이 없어 넣지 않음 · skip: 바로 접속을 끈 세션
   */
  sessionUpdateSecret(id: string, secret: { password?: string; passphrase?: string }, add?: boolean): Promise<SecretUpdate>;
  /** 편집 창의 '보기'용. 보관함에 저장된 비밀번호나 키 암호(없으면 null) */
  sessionRevealSecret(id: string, kind: "password" | "passphrase"): Promise<string | null>;
  /** 그룹 이름 바꾸기(빈 이름이면 그룹 없음으로). 바뀐 세션 수 */
  sessionsRenameGroup(from: string, to: string): Promise<number>;
  /** 미리 만든 그룹 + 세션에 적힌 그룹 */
  groupsList(): Promise<Group[]>;
  /** 사이드바를 끌어서 정한 순서로 보여 주는지(아니면 가나다순) */
  sidebarManual(): Promise<boolean>;
  /** 사이드바 순서 저장: 그룹 순서와, 순서대로 늘어놓은 세션과 그 그룹 */
  sidebarReorder(groups: string[], sessions: { id: string; group: string | null }[]): Promise<void>;
  groupAdd(name: string, color: SessionColor | null): Promise<Group>;
  groupSetColor(name: string, color: SessionColor | null): Promise<void>;
  /** 그룹을 지운다. 그 그룹의 세션은 그룹 없음으로. 옮긴 세션 수 */
  groupDelete(name: string): Promise<number>;
  snippetsList(): Promise<Snippet[]>;
  snippetSave(s: Snippet): Promise<Snippet>;
  snippetDelete(id: string): Promise<void>;
  /** 세션 기록 폴더를 열고 경로를 돌려준다 */
  openLogsDir(): Promise<string>;
  sftpList(termId: string, path: string): Promise<RemoteListing>;
  /** 터미널 셸이 지금 있는 폴더. 알 수 없으면 null */
  sftpCwd(termId: string): Promise<string | null>;
  /** 파일이면 local = 저장할 파일, 폴더면 local 폴더 안에 같은 이름으로. 옮긴 바이트 수 */
  sftpDownload(termId: string, remote: string, local: string, isDir: boolean, overwrite: boolean, transferId: string): Promise<number>;
  /** 파일·폴더들을 원격 폴더로. 올린 파일 수 */
  sftpUpload(termId: string, locals: string[], remoteDir: string, transferId: string): Promise<number>;
  sftpCancel(transferId: string): Promise<void>;
  onSftpProgress(cb: (e: SftpProgress) => void): Promise<() => void>;
  sftpMkdir(termId: string, path: string): Promise<void>;
  sftpRemove(termId: string, path: string, isDir: boolean): Promise<void>;
  sftpRename(termId: string, from: string, to: string): Promise<void>;
  /** sessionId가 없으면 OS 기본 셸을 연다. 터미널 id를 돌려준다. */
  termOpen(sessionId: string | null, cols: number, rows: number, opts?: OpenOptions): Promise<string>;
  /** 서버 질문에 답한다. null이면 취소 */
  termAuthAnswer(id: string, answers: string[] | null): Promise<void>;
  onAuthPrompt(cb: (e: AuthPrompt) => void): Promise<() => void>;
  sshConfigHosts(): Promise<ConfigHost[]>;
  /** 터미널에 직접 쓰는 문구와 메뉴의 언어를 맞춘다 */
  appSetLanguage(lang: Language): Promise<void>;
  /** 사용자가 확인한 호스트 키를 보관함에 저장한다 */
  hostTrust(hostId: string, fingerprint: string): Promise<void>;
  knownHostsList(): Promise<KnownHost[]>;
  knownHostRemove(hostId: string): Promise<void>;
  termWrite(id: string, data: string): Promise<void>;
  termResize(id: string, cols: number, rows: number): Promise<void>;
  termClose(id: string): Promise<void>;
  /** 로컬 셸의 지금 폴더를 Finder·탐색기로 열고 그 경로를 돌려준다. hint는 셸이 알려 준 폴더 */
  termRevealCwd(id: string, hint: string | null): Promise<string>;
  /** 터미널 안 프로그램이 보낸 복사(OSC 52)를 클립보드에 넣는다 */
  clipboardWrite(text: string): Promise<void>;
  /** 앱 안에서 내려받아 설치할 수 있는 글꼴 이름 */
  fontsInstallable(): Promise<string[]>;
  /** 이 PC에서 고를 수 있는 셸(cmd, PowerShell, WSL 배포판, /etc/shells …) */
  localShells(): Promise<ShellChoice[]>;
  /** 로컬 셸에 끌어다 놓은 파일들 → 그 셸에 맞게 적은 경로 */
  termDropText(id: string, paths: string[]): Promise<string>;
  /** 링크를 기본 브라우저로 연다(http·https만) */
  openUrl(url: string): Promise<void>;
  /** 글꼴을 내려받아 이 사용자 계정에 설치한다 */
  fontInstall(family: string): Promise<void>;
  onTermData(cb: (e: TermData) => void): Promise<() => void>;
  onTermExit(cb: (e: TermExit) => void): Promise<() => void>;
  onTermLatency(cb: (e: TermLatency) => void): Promise<() => void>;
}

const tauriBackend: Backend = {
  vaultStatus: () => invoke("vault_status"),
  vaultCreate: (password) => invoke("vault_create", { password }),
  vaultUnlock: (password) => invoke("vault_unlock", { password }),
  vaultUnlockAuto: () => invoke("vault_unlock_auto"),
  vaultDisablePassword: (password) => invoke("vault_disable_password", { password }),
  vaultEnablePassword: (password) => invoke("vault_enable_password", { password }),
  vaultLock: () => invoke("vault_lock"),
  vaultChangePassword: (oldPassword, newPassword) => invoke("vault_change_password", { oldPassword, newPassword }),
  vaultExport: (dest, password, appSettings) => invoke("vault_export", { dest, password: password ?? null, appSettings: appSettings ?? null }),
  vaultTakeAppSettings: () => invoke("vault_take_app_settings"),
  vaultVerifyPassword: (password) => invoke("vault_verify_password", { password }),
  scriptReadFile: (path) => invoke("script_read_file", { path }),
  vaultMerge: (src, password) => invoke("vault_merge", { src, password }),
  vaultImport: (src, password) => invoke("vault_import", { src, password }),
  vaultBackups: () => invoke("vault_backups"),
  vaultRestore: (backup, password) => invoke("vault_restore", { backup, password }),
  appLog: (level, message) => invoke("app_log", { level, message }),
  sessionsList: () => invoke("sessions_list"),
  sessionSave: (session, secret) => invoke("session_save", { session, secret: secret ?? null }),
  sessionDelete: (id) => invoke("session_delete", { id }),
  sessionDuplicate: (id) => invoke("session_duplicate", { id }),
  sessionRevealSecret: (id, kind) => invoke("session_reveal_secret", { id, kind }),
  sessionUpdateSecret: (id, secret, add) =>
    invoke("session_update_secret", { id, password: secret.password ?? null, passphrase: secret.passphrase ?? null, add: add ?? false }),
  sessionsRenameGroup: (from, to) => invoke("sessions_rename_group", { from, to }),
  groupsList: () => invoke("groups_list"),
  sidebarManual: () => invoke("sidebar_manual"),
  sidebarReorder: (groups, sessions) => invoke("sidebar_reorder", { groups, sessions }),
  groupAdd: (name, color) => invoke("group_add", { name, color }),
  groupSetColor: (name, color) => invoke("group_set_color", { name, color }),
  groupDelete: (name) => invoke("group_delete", { name }),
  snippetsList: () => invoke("snippets_list"),
  snippetSave: (snippet) => invoke("snippet_save", { snippet }),
  snippetDelete: (id) => invoke("snippet_delete", { id }),
  openLogsDir: () => invoke("open_logs_dir"),
  sftpList: (id, path) => invoke("sftp_list", { id, path }),
  sftpCwd: (id) => invoke("sftp_cwd", { id }),
  sftpDownload: (id, remote, local, isDir, overwrite, transferId) => invoke("sftp_download", { id, remote, local, isDir, overwrite, transferId }),
  sftpUpload: (id, locals, remoteDir, transferId) => invoke("sftp_upload", { id, locals, remoteDir, transferId }),
  sftpCancel: (transferId) => invoke("sftp_cancel", { transferId }),
  onSftpProgress: (cb) => listen<SftpProgress>("sftp-progress", (e) => cb(e.payload)),
  sftpMkdir: (id, path) => invoke("sftp_mkdir", { id, path }),
  sftpRemove: (id, path, isDir) => invoke("sftp_remove", { id, path, isDir }),
  sftpRename: (id, from, to) => invoke("sftp_rename", { id, from, to }),
  termOpen: (sessionId, cols, rows, opts) =>
    invoke("term_open", { sessionId, cols, rows, password: opts?.password ?? null, passphrase: opts?.passphrase ?? null, user: opts?.user ?? null, promptKey: opts?.promptKey ?? null, shell: opts?.shell ?? null, script: opts?.script ?? null }),
  termAuthAnswer: (id, answers) => invoke("term_auth_answer", { id, answers }),
  onAuthPrompt: (cb) => listen<AuthPrompt>("term-auth-prompt", (e) => cb(e.payload)),
  sshConfigHosts: () => invoke("ssh_config_hosts"),
  appSetLanguage: (lang) => invoke("app_set_language", { lang }),
  hostTrust: (hostId, fingerprint) => invoke("host_trust", { hostId, fingerprint }),
  knownHostsList: () => invoke("known_hosts_list"),
  knownHostRemove: (hostId) => invoke("known_host_remove", { hostId }),
  termWrite: (id, data) => invoke("term_write", { id, data }),
  termResize: (id, cols, rows) => invoke("term_resize", { id, cols, rows }),
  termClose: (id) => invoke("term_close", { id }),
  termRevealCwd: (id, hint) => invoke("term_reveal_cwd", { id, hint }),
  clipboardWrite: (text) => invoke("clipboard_write", { text }),
  fontsInstallable: () => invoke("fonts_installable"),
  localShells: () => invoke("local_shells"),
  termDropText: (id, paths) => invoke("term_drop_text", { id, paths }),
  openUrl: (url) => invoke("open_url", { url }),
  fontInstall: (family) => invoke("font_install", { family }),
  onTermData: (cb) => listen<TermData>("term-data", (e) => cb(e.payload)),
  onTermExit: (cb) => listen<TermExit>("term-exit", (e) => cb(e.payload)),
  onTermLatency: (cb) => listen<TermLatency>("term-latency", (e) => cb(e.payload)),
};

// ---- 브라우저용 가짜 백엔드 (화면 확인 전용, 저장하지 않음) ----

function createMockBackend(): Backend {
  let exists = false;
  let unlocked = false;
  let passwordless = false;
  let groups: Group[] = [];
  let manualOrder = false;
  // 미리보기: 내보낸 파일의 앱 설정과, 가져온 뒤 아직 적용하지 않은 앱 설정
  let exportedSettings: string | null = null;
  let pendingSettings: string | null = null;
  let snippets: Snippet[] = [
    { id: "s1", name: "도커 로그", command: "docker compose logs -f --tail=200 api" },
    { id: "s2", name: "디스크 사용량", command: "df -h" },
  ];
  const latencySubs = new Set<(e: TermLatency) => void>();
  const progressSubs = new Set<(e: SftpProgress) => void>();
  const cancelled = new Set<string>();
  /** 미리보기: 2초 동안 진행률을 흉내 낸다 */
  const fakeTransfer = async (transferId: string, total: number, files: number) => {
    for (let i = 0; i <= 20; i++) {
      if (cancelled.has(transferId)) throw TRANSFER_CANCELLED;
      const done = Math.round((total * i) / 20);
      const filesDone = Math.min(files, Math.floor((files * i) / 20));
      progressSubs.forEach((cb) => cb({ transferId, done, total, file: `file-${filesDone + 1}.log`, filesDone, filesTotal: files }));
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const remoteTree: Record<string, RemoteEntry[]> = {
    "/home/dev": [
      { name: "app", isDir: true, isLink: false, size: 0, mtime: 1763600000 },
      { name: "logs", isDir: true, isLink: false, size: 0, mtime: 1763600000 },
      { name: ".bashrc", isDir: false, isLink: false, size: 3771, mtime: 1763000000 },
      { name: "notes.txt", isDir: false, isLink: false, size: 1204, mtime: 1763650000 },
    ],
    "/home/dev/app": [{ name: "docker-compose.yml", isDir: false, isLink: false, size: 862, mtime: 1763640000 }],
    "/home/dev/logs": [{ name: "api.log", isDir: false, isLink: false, size: 5_242_880, mtime: 1763660000 }],
  };
  const norm = (p: string) => {
    const parts: string[] = [];
    for (const seg of p.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    return "/" + parts.join("/");
  };
  // 미리보기: 보관함에 저장된 비밀번호(dev-box는 틀린 값이 들어 있다)
  const storedPasswords: Record<string, string> = { m3: "old-wrong" };
  let sessions: Session[] = [
    { id: "m1", name: "localhost", group: null, kind: "local", shell: "zsh" },
    { id: "m2", name: "prod-web-01", group: null, kind: "ssh", host: "10.0.1.21", port: 22, user: "deploy", auth: "key", hasPrivateKey: true },
    { id: "m3", name: "dev-box", group: null, kind: "ssh", host: "dev.internal", port: 2222, user: "dev", auth: "password", hasPassword: true },
  ];
  const dataSubs = new Set<(e: TermData) => void>();
  const exitSubs = new Set<(e: TermExit) => void>();
  const lines = new Map<string, string>();
  /** 비밀번호를 묻는 중이라 친 글자를 돌려주지 않는 터미널 */
  const noEcho = new Set<string>();
  /** 늦게 답할 때 마지막으로 보낼 시각(순서를 지키려고) */
  const echoAt = new Map<string, number>();
  const toB64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  const emit = (id: string, text: string) => dataSubs.forEach((cb) => cb({ id, data: toB64(text) }));
  let seq = 0;
  const trusted = new Set<string>();
  let pendingTrust: string | null = null;
  const wait = () => new Promise((r) => setTimeout(r, 120));

  return {
    async vaultStatus() {
      return { exists, unlocked, path: "(브라우저 미리보기 — 저장하지 않음)", passwordless };
    },
    async vaultCreate() {
      await wait();
      exists = true;
      unlocked = true;
    },
    async vaultUnlock(password) {
      await wait();
      if (!password) throw "마스터 비밀번호가 맞지 않습니다.";
      unlocked = true;
    },
    async vaultUnlockAuto() {
      await wait();
      if (!passwordless) throw "이 PC의 열쇠 파일이 없습니다.";
      unlocked = true;
    },
    async vaultDisablePassword(password) {
      await wait();
      if (!password) throw "지금 마스터 비밀번호가 맞지 않습니다.";
      passwordless = true;
    },
    async vaultEnablePassword() {
      await wait();
      passwordless = false;
    },
    async vaultLock() {
      unlocked = false;
    },
    async vaultChangePassword(oldPassword) {
      await wait();
      if (oldPassword !== "test1234") throw "지금 마스터 비밀번호가 맞지 않습니다.";
    },
    async vaultExport(dest, _password, appSettings) {
      exportedSettings = appSettings ?? null;
      (window as unknown as { __lastExport?: unknown }).__lastExport = { dest, appSettings };
    },
    async vaultMerge(_src, password) {
      if (password === "wrong") throw "비밀번호가 틀렸거나 파일이 손상되었습니다.";
      const fresh = !sessions.some((s) => s.id === "imp1");
      if (fresh) sessions = [...sessions, { id: "imp1", name: "imported-box", group: null, kind: "ssh", host: "10.9.9.9", port: 22, user: "me", auth: "agent" } as Session];
      const names = sessions.filter((s) => s.id !== "imp1").map((s) => s.name);
      return { sessions: fresh ? 1 : 0, skipped: names.length + (fresh ? 0 : 1), skippedNames: fresh ? names : [...names, "imported-box"], groups: 0, snippets: 0, hosts: 0, appSettings: exportedSettings };
    },
    async vaultVerifyPassword(password) {
      if (!password || password === "wrong") throw "마스터 비밀번호가 맞지 않습니다.";
    },
    async scriptReadFile(path) {
      const name = path.split(/[\\/]/).pop() ?? path;
      if (!/\.(sh|txt)$/i.test(name)) throw ".sh 파일이나 .txt 파일만 넣을 수 있습니다.";
      return { name, body: `#!/bin/sh\necho "hello $1"\n` };
    },
    async vaultTakeAppSettings() {
      const s = pendingSettings;
      pendingSettings = null;
      return s;
    },
    async vaultImport() {
      pendingSettings = exportedSettings;
      exists = true;
      unlocked = true;
    },
    async vaultBackups() {
      const now = Math.floor(Date.now() / 1000);
      return [
        { path: "/backups/vault-20261121-090000.sshv", modified: now - 3600, size: 4096 },
        { path: "/backups/vault-20261120-180000.sshv", modified: now - 86400, size: 3900 },
      ];
    },
    async vaultRestore(_backup, password) {
      await wait();
      if (!password) throw "마스터 비밀번호가 맞지 않거나 파일이 손상되었습니다.";
      unlocked = true;
    },
    async appLog(level, message) {
      console.info(`[appLog:${level}]`, message);
    },
    async sessionsList() {
      return sessions;
    },
    async sessionSave(session, secret) {
      const saved = { ...session, id: session.id || `m${Date.now()}` };
      if (secret?.clear) delete storedPasswords[saved.id];
      if (secret?.password) storedPasswords[saved.id] = secret.password;
      saved.hasPassword = storedPasswords[saved.id] !== undefined;
      sessions = sessions.some((s) => s.id === saved.id)
        ? sessions.map((s) => (s.id === saved.id ? saved : s))
        : [...sessions, saved];
      return saved;
    },
    async sessionRevealSecret(id, kind) {
      return kind === "password" ? (storedPasswords[id] ?? null) : null;
    },
    async sessionUpdateSecret(id, secret, add) {
      if (sessions.find((s) => s.id === id)?.askLogin) return "skip";
      if (!secret.password) return "none";
      if (storedPasswords[id] === secret.password) return "unchanged";
      if (storedPasswords[id] === undefined && !add) return "none";
      storedPasswords[id] = secret.password;
      return "updated";
    },
    async sessionDelete(id) {
      sessions = sessions.filter((s) => s.id !== id).map((s) => (s.jumpId === id ? { ...s, jumpId: null } : s));
    },
    async sessionDuplicate(id) {
      const src = sessions.find((s) => s.id === id);
      if (!src) throw "세션을 찾을 수 없습니다.";
      const copy = { ...src, id: `m${Date.now()}`, name: `${src.name} 복사` };
      sessions = [...sessions, copy];
      return copy;
    },
    async sessionsRenameGroup(from, to) {
      const name = to.trim();
      let n = 0;
      sessions = sessions.map((s) => (s.group === from ? (n++, { ...s, group: name || null }) : s));
      if (!name || groups.some((g) => g.name === name)) groups = groups.filter((g) => g.name !== from);
      else groups = groups.map((g) => (g.name === from ? { ...g, name } : g));
      return n;
    },
    async sidebarManual() {
      return manualOrder;
    },
    async sidebarReorder(order, places) {
      const rest = [...sessions];
      const next: Session[] = [];
      for (const p of places) {
        const i = rest.findIndex((s) => s.id === p.id);
        if (i < 0) continue;
        next.push({ ...rest.splice(i, 1)[0], group: p.group });
      }
      sessions = [...next, ...rest];
      const old = [...groups];
      const ordered: Group[] = [];
      for (const name of order) {
        const i = old.findIndex((g) => g.name === name);
        ordered.push(i >= 0 ? old.splice(i, 1)[0] : { name, color: null });
      }
      groups = [...ordered, ...old];
      manualOrder = true;
    },
    async groupsList() {
      const used = sessions.map((s) => s.group?.trim()).filter((g): g is string => !!g);
      return [...groups, ...[...new Set(used)].filter((g) => !groups.some((x) => x.name === g)).map((name) => ({ name, color: null }))];
    },
    async groupAdd(name, color) {
      const n = name.trim();
      if (!n) throw "그룹 이름을 입력하세요.";
      if (groups.some((g) => g.name === n) || sessions.some((s) => s.group?.trim() === n)) throw "같은 이름의 그룹이 있습니다.";
      const g = { name: n, color };
      groups = [...groups, g];
      return g;
    },
    async groupSetColor(name, color) {
      if (groups.some((g) => g.name === name)) groups = groups.map((g) => (g.name === name ? { ...g, color } : g));
      else groups = [...groups, { name, color }];
    },
    async groupDelete(name) {
      groups = groups.filter((g) => g.name !== name);
      let n = 0;
      sessions = sessions.map((s) => (s.group === name ? (n++, { ...s, group: null }) : s));
      return n;
    },
    async snippetsList() {
      return snippets;
    },
    async snippetSave(s) {
      if (!s.command.trim()) throw "명령을 입력하세요.";
      const saved = { ...s, id: s.id || `sn${Date.now()}`, name: s.name.trim() || s.command.split("\n")[0].slice(0, 40) };
      snippets = snippets.some((x) => x.id === saved.id) ? snippets.map((x) => (x.id === saved.id ? saved : x)) : [...snippets, saved];
      return saved;
    },
    async snippetDelete(id) {
      snippets = snippets.filter((x) => x.id !== id);
    },
    async openLogsDir() {
      return "(브라우저 미리보기)";
    },
    async sftpList(_id, path) {
      const abs = norm(path.trim() ? path : "/home/dev");
      const entries = remoteTree[abs];
      if (!entries) throw "경로를 찾지 못했습니다: No such file";
      await wait();
      return { path: abs, entries };
    },
    async sftpCwd() {
      return "/home/dev/app";
    },
    async sftpDownload(_id, _remote, _local, _isDir, _overwrite, transferId) {
      await fakeTransfer(transferId, 5_242_880, 3);
      return 5_242_880;
    },
    async sftpUpload(_id, locals, dir, transferId) {
      await fakeTransfer(transferId, 1_048_576 * locals.length, locals.length);
      for (const local of locals) {
        const name = local.split(/[\\/]/).pop() ?? "file";
        (remoteTree[norm(dir)] ??= []).push({ name, isDir: false, isLink: false, size: 100, mtime: Date.now() / 1000 });
      }
      return locals.length;
    },
    async sftpCancel(transferId) {
      cancelled.add(transferId);
    },
    async onSftpProgress(cb) {
      progressSubs.add(cb);
      return () => progressSubs.delete(cb);
    },
    async sftpMkdir(_id, path) {
      const abs = norm(path);
      const parent = abs.slice(0, abs.lastIndexOf("/")) || "/";
      (remoteTree[parent] ??= []).push({ name: abs.split("/").pop()!, isDir: true, isLink: false, size: 0, mtime: Date.now() / 1000 });
      remoteTree[abs] = [];
    },
    async sftpRemove(_id, path) {
      const abs = norm(path);
      const parent = abs.slice(0, abs.lastIndexOf("/")) || "/";
      remoteTree[parent] = (remoteTree[parent] ?? []).filter((e) => e.name !== abs.split("/").pop());
    },
    async sftpRename(_id, from, to) {
      const a = norm(from);
      const parent = a.slice(0, a.lastIndexOf("/")) || "/";
      remoteTree[parent] = (remoteTree[parent] ?? []).map((e) => (e.name === a.split("/").pop() ? { ...e, name: norm(to).split("/").pop()! } : e));
    },
    async termOpen(sessionId, _cols, _rows, opts) {
      const s = sessions.find((x) => x.id === sessionId);
      // 미리보기: 처음 연결하는 SSH 세션은 호스트 키 확인과 비밀번호 입력을 흉내 낸다.
      if (s?.kind === "ssh" && !trusted.has(s.id)) {
        pendingTrust = s.id;
        throw `hostkey:${JSON.stringify({ kind: "unknown", hostId: `${s.host}:${s.port ?? 22}`, algorithm: "ssh-ed25519", fingerprint: "SHA256:mOcKpReViEw0nLy4bRoWsEr+xYz1234567890abc" })}`;
      }
      if (s?.kind === "ssh" && !s.user?.trim() && !opts?.user) throw `ask:${JSON.stringify({ kind: "user", message: "" })}`;
      // 미리보기: 'test-only'만 맞는 비밀번호다. 다시 물어본 값은 무엇이든 맞는 것으로 친다.
      // 미리보기: 스크립트 실행은 저장된 비밀번호를 쓰지 않고 반드시 다시 묻는다.
      if (opts?.script && s?.kind === "ssh" && s.auth === "password" && !opts.password) throw `ask:${JSON.stringify({ kind: "password", message: "" })}`;
      if (s?.kind === "ssh" && s.auth === "password" && !opts?.password) {
        const stored = storedPasswords[s.id];
        if (stored !== "test-only") throw `ask:${JSON.stringify({ kind: "password", message: stored ? "비밀번호가 맞지 않습니다." : "" })}`;
      }
      const id = `t${++seq}`;
      if (s?.kind === "ssh") {
        const tick = setInterval(() => latencySubs.forEach((cb) => cb({ id, ms: 20 + Math.round(Math.random() * 40) })), 2000);
        exitSubs.add(({ id: gone }) => gone === id && clearInterval(tick));
      }
      if (opts?.script) {
        const r = opts.script;
        const w = window as unknown as { __scriptRuns?: unknown[] };
        (w.__scriptRuns ??= []).push({ sessionId, ...r });
        setTimeout(() => {
          emit(id, `\x1b[2m[SSHBook] ${r.name} 실행 · ${r.sudoUser ? `sudo -u ${r.sudoUser}` : "접속 계정"} · ${r.dir || "~"}\x1b[0m\r\n`);
          emit(id, `args: ${r.args.map((a) => `[${a}]`).join(" ")}\r\n`);
          emit(id, `\r\n\x1b[2m[SSHBook] 끝남 (종료 코드 0) · 이 탭은 셸로 남습니다.\x1b[0m\r\n${s?.name ?? "local"} $ `);
        }, 50);
        return id;
      }
      setTimeout(() => {
        emit(id, `\x1b[2m브라우저 미리보기입니다. 실제 연결은 Tauri 앱에서 동작합니다.\x1b[0m\r\n`);
        emit(id, `${s ? s.name : "local"} $ `);
      }, 50);
      return id;
    },
    async termWrite(id, data) {
      // 미리보기: window.__echoDelay(ms)를 주면 느린 서버처럼 늦게 답한다(입력 미리보기 확인용). 순서는 지킨다.
      const delay = (window as unknown as { __echoDelay?: number }).__echoDelay ?? 0;
      const out = (text: string) => {
        if (!delay) return emit(id, text);
        const at = Math.max(Date.now() + delay, (echoAt.get(id) ?? 0) + 1);
        echoAt.set(id, at);
        setTimeout(() => emit(id, text), at - Date.now());
      };
      // 미리보기: exit를 치면 연결이 끊긴 것처럼 보여 준다(⌘R·Ctrl+R 재연결 확인용).
      if (data === "\r") {
        const line = (lines.get(id) ?? "").trim();
        lines.delete(id);
        // 미리보기: 비밀번호 입력은 친 글자를 돌려주지 않는다.
        if (noEcho.delete(id)) return out("\r\n$ ");
        if (line === "pw") {
          noEcho.add(id);
          return out("\r\nPassword: ");
        }
        if (line === "exit") {
          out("\r\nlogout\r\n");
          return void setTimeout(() => exitSubs.forEach((cb) => cb({ id, code: 0 })), 30 + delay);
        }
        // 미리보기: 터미널 안 프로그램이 클립보드에 복사하는 것(OSC 52)을 흉내 낸다.
        // 미리보기: 링크가 든 출력
        if (line === "link") return out("\r\nhttps://example.com/docs?a=1&b=2\r\n$ ");
        // 미리보기: Claude Code처럼 마우스 추적을 켜고, 글자 뒤에 링크를 숨긴(OSC 8) 출력
        if (line === "osc8")
          return out("\x1b[?1000h\x1b[?1006h\r\n\x1b]8;;https://claude.ai/login?code=abc\x07Sign in here\x1b]8;;\x07  https://example.com/plain\r\n$ ");
        if (line === "osc52") return out(`\x1b]52;c;${btoa("copied by app")}\x07\r\n$ `);
        // 미리보기: Claude Code·tmux처럼 전체 화면을 쓰면서 마우스 추적 등을 켜 둔다. 이어서 exit를 치면 켜 둔 채로 끊긴다.
        if (line === "tui")
          return out("\x1b[?1049h\x1b[?25l\x1b[?1h\x1b[?1003h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b[2J\x1b[H전체 화면 프로그램\r\n");
        return out("\r\n$ ");
      }
      // 미리보기: Shift+Enter(ESC+Enter)는 명령을 실행하지 않고 다음 줄로 넘긴다.
      if (data === "\x1b\r") {
        lines.set(id, (lines.get(id) ?? "") + "\n");
        return out("\r\n> ");
      }
      if (noEcho.has(id)) return void lines.set(id, (lines.get(id) ?? "") + data);
      // 미리보기: 지우기는 셸처럼 왼쪽 글자를 지운다(한글은 두 칸).
      if (data === "\x7f") {
        const chars = [...(lines.get(id) ?? "")];
        const last = chars.pop();
        if (last === undefined) return;
        lines.set(id, chars.join(""));
        return out(/[\u1100-\u115f\u3131-\u318e\uac00-\ud7a3]/.test(last) ? "\b\b  \b\b" : "\b \b");
      }
      lines.set(id, (lines.get(id) ?? "") + data);
      out(data);
    },
    async termResize() {},
    async termClose() {},
    async termRevealCwd(_id, hint) {
      return hint ?? "/home/mock";
    },
    async clipboardWrite(text) {
      await navigator.clipboard.writeText(text);
    },
    async openUrl(url) {
      (window as unknown as { __openedUrls?: string[] }).__openedUrls = [...((window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []), url];
    },
    async termDropText(_id, paths) {
      return paths.map((p) => (/^[\w./-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`)).join(" ") + (paths.length ? " " : "");
    },
    async localShells() {
      return [
        { label: "Git Bash", command: '"C:\\Program Files\\Git\\bin\\bash.exe" --login -i' },
        { label: "zsh", command: "/bin/zsh" },
        { label: "WSL: Ubuntu-24.04", command: "wsl.exe -d Ubuntu-24.04" },
      ];
    },
    async fontsInstallable() {
      return ["D2Coding", "JetBrains Mono", "Fira Code", "Source Code Pro"];
    },
    async fontInstall() {
      await new Promise((r) => setTimeout(r, 300));
    },
    async hostTrust() {
      if (pendingTrust) trusted.add(pendingTrust);
    },
    async knownHostsList() {
      return [...trusted].map((id) => {
        const s = sessions.find((x) => x.id === id);
        return { hostId: `${s?.host}:${s?.port ?? 22}`, algorithm: "ssh-ed25519", fingerprint: "SHA256:mOcKpReViEw0nLy4bRoWsEr+xYz1234567890abc" };
      });
    },
    async knownHostRemove(hostId) {
      for (const id of trusted) {
        const s = sessions.find((x) => x.id === id);
        if (`${s?.host}:${s?.port ?? 22}` === hostId) trusted.delete(id);
      }
    },
    async termAuthAnswer() {},
    async onAuthPrompt() {
      return () => {};
    },
    async appSetLanguage() {},
    async sshConfigHosts() {
      return [
        { alias: "staging", host: "10.0.2.15", port: 22, user: "deploy", identityFile: "~/.ssh/id_ed25519", proxyJump: "bastion" },
        { alias: "bastion", host: "bastion.example.com", port: 2222, user: "ops", identityFile: null, proxyJump: null },
        { alias: "prod-web-01", host: "10.0.1.21", port: 22, user: "deploy", identityFile: null, proxyJump: null },
      ];
    },
    async onTermData(cb) {
      dataSubs.add(cb);
      return () => dataSubs.delete(cb);
    },
    async onTermExit(cb) {
      exitSubs.add(cb);
      return () => exitSubs.delete(cb);
    },
    async onTermLatency(cb) {
      latencySubs.add(cb);
      return () => latencySubs.delete(cb);
    },
  };
}

// 가짜 백엔드는 개발 미리보기 전용이다. 이 조건 덕분에 배포 빌드에서는 코드째 빠진다.
export const api: Backend = import.meta.env.DEV && !inTauri ? createMockBackend() : tauriBackend;

export function errorText(e: unknown): string {
  if (typeof e === "string") return translateBackend(e);
  if (e instanceof Error) return translateBackend(e.message);
  return String(e);
}
