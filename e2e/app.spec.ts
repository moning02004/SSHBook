import { expect, test, type Locator, type Page } from "@playwright/test";

const MASTER = "Tiger-Moon-Lake-42";

const terminal = (page: Page) => page.locator(".xterm-rows").last();

// 화면 글자를 DOM에서 읽으므로 GPU(WebGL) 그리기는 끈다.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("sshbook.settings")) localStorage.setItem("sshbook.settings", JSON.stringify({ gpuRender: false }));
  });
});

async function createVault(page: Page) {
  await page.goto("/");
  const fields = page.locator('input[type="password"]');
  await fields.nth(0).fill(MASTER);
  await fields.nth(1).fill(MASTER);
  await page.getByRole("button", { name: "만들기", exact: true }).click();
  await expect(page.getByRole("button", { name: "새 세션" })).toBeVisible();
}

async function openLocal(page: Page) {
  await page.getByTitle("localhost 연결").click();
  await expect(terminal(page)).toContainText("localhost $");
}

async function lockAndUnlock(page: Page) {
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "보안" }).click();
  await page.getByRole("button", { name: "잠그기", exact: true }).click();
  await page.locator("[role=alertdialog] .danger-fill").click();
  const field = page.locator('input[type="password"]');
  await expect(field).toHaveCount(1);
  await field.fill(MASTER);
  await page.getByRole("button", { name: "잠금 해제", exact: true }).click();
}

test("보관함 → 연결 → 분할 → 잠금 → 끊긴 채로 복원 → 다시 연결", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.keyboard.press("Alt+Shift+ArrowRight");
  await expect(page.locator(".group")).toHaveCount(2);
  // 배치가 저장될 시간을 준다.
  await page.waitForTimeout(600);

  await lockAndUnlock(page);
  await expect(page.locator(".group")).toHaveCount(2);
  await expect(page.locator(".xterm-rows").first()).toContainText("연결되지 않음");
  await expect(page.getByRole("button", { name: "다시 열기" })).toHaveCount(0);

  await page.locator(".xterm-helper-textarea").last().focus();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+r" : "Control+r");
  await expect(page.locator(".xterm-rows", { hasText: "$" }).first()).toBeVisible();
});

/** 셸로 보낸 글자를 모은다. 부를 때마다 그동안 모은 것을 돌려주고 비운다. */
async function captureSent(page: Page) {
  await page.evaluate(async () => {
    const { api } = await import("/src/lib/api.ts" as string);
    const sent: string[] = [];
    (window as unknown as { __sent: string[] }).__sent = sent;
    const write = api.termWrite;
    api.termWrite = (id: string, data: string) => (sent.push(data), write(id, data));
  });
  return () => page.evaluate(() => (window as unknown as { __sent: string[] }).__sent.splice(0).join(""));
}

/** 보고 있는 창에서 exit로 연결을 끊는다. */
async function hangUpShell(page: Page) {
  await page.keyboard.press("Enter"); // 앞서 들어간 글자가 있으면 줄을 비운다
  await page.keyboard.type("exit");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("연결 종료");
}

const reconnectKey = process.platform === "darwin" ? "Meta+r" : "Control+r";

test("마우스를 쓰는 전체 화면 프로그램(Claude Code·tmux)이 뜬 채로 끊겨도, 다시 연결하면 마우스 움직임이 셸에 글자로 들어가지 않는다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  const sent = await captureSent(page);
  const box = (await page.locator(".xterm-screen").last().boundingBox())!;
  const wiggle = async () => {
    await page.mouse.move(box.x + 300, box.y + 300);
    await page.mouse.move(box.x + 400, box.y + 360, { steps: 4 });
  };

  // 프로그램이 떠 있는 동안에는 마우스 움직임을 프로그램에 보낸다.
  await page.keyboard.type("tui");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("전체 화면 프로그램");
  await expect(terminal(page)).not.toContainText("localhost $");
  await sent();
  await wiggle();
  expect(await sent()).toMatch(/^(\x1b\[<35;\d+;\d+M)+$/);

  // 끊기면 마지막 화면은 남고, 마우스로 글자를 고를 수 있다.
  await hangUpShell(page);
  const last = terminal(page).locator("> div", { hasText: "전체 화면 프로그램" });
  await expect(last).toBeVisible();
  const row = (await last.boundingBox())!;
  await page.mouse.move(row.x + 1, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(row.x + 100, row.y + row.height / 2, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator(".xterm-selection div")).not.toHaveCount(0);

  // 다시 연결하면 원래 화면으로 돌아와 새 프롬프트가 아래에 나오고, 커서도 보인다.
  await page.keyboard.press(reconnectKey);
  await expect(terminal(page).locator("> div", { hasText: "localhost $" })).toHaveCount(2);
  await expect(terminal(page)).not.toContainText("전체 화면 프로그램");
  await expect(terminal(page).locator(".xterm-cursor")).toHaveCount(1);

  // 마우스를 움직이거나(Ctrl을 누른 채로도) 창을 오가도 셸에 아무것도 들어가지 않는다.
  // 화살표 키는 셸 방식으로, 붙여넣은 글은 앞뒤 표시(ESC[200~) 없이 간다.
  await sent();
  await page.keyboard.down("Control");
  await wiggle();
  await page.keyboard.up("Control");
  await wiggle();
  const input = page.locator(".xterm-helper-textarea").last();
  await input.blur();
  await input.focus();
  await page.keyboard.press("ArrowUp");
  await input.evaluate((el) => {
    const clip = new DataTransfer();
    clip.setData("text/plain", "x");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true, composed: true }));
  });
  expect(await sent()).toBe("\x1b[Ax");
});

test("셸에서 끊긴 창을 다시 연결하면 지난 출력을 덮지 않고 그 아래에 이어진다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.keyboard.type("before");
  await hangUpShell(page);
  await page.keyboard.press(reconnectKey);
  await expect(terminal(page)).toContainText(/localhost \$ before.*exit.*logout.*연결 종료.*localhost \$/);
});

test("새 세션은 단계별로 입력하고 저장하면 바로 연결한다", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "새 세션" }).click();
  const dialog = page.locator(".session-editor");
  await dialog.getByRole("button", { name: "다음" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("호스트를 입력하세요.");

  await dialog.getByPlaceholder("10.0.1.21 또는 example.com").fill("e2e.internal");
  await dialog.getByRole("button", { name: "다음" }).click();
  await expect(dialog.getByRole("tab", { name: "인증" })).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("textbox", { name: "사용자", exact: true }).fill("tester");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("tab", { name: "표시" })).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("button", { name: "다음" }).click();
  await dialog.getByRole("button", { name: "다음" }).click();
  await dialog.getByRole("button", { name: "저장하고 연결" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(terminal(page)).toContainText("처음 연결하는 서버");
  await page.keyboard.type("yes");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("비밀번호");
  await page.keyboard.type("test-only");
  await page.keyboard.press("Enter");
  // 저장된 비밀번호가 없었으므로 저장할지 묻는다.
  await expect(terminal(page)).toContainText("이 비밀번호를 보관함에 저장할까요?");
  await page.keyboard.type("y");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("✓ 비밀번호를 보관함에 저장했습니다.");
  await expect(terminal(page)).toContainText("e2e.internal $");
  await expect(terminal(page)).not.toContainText("test-only");
});

test("새 세션은 왼쪽 항목도 순서대로만 넘어가고, 지나온 항목으로는 돌아갈 수 있다", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "새 세션" }).click();
  const dialog = page.locator(".session-editor");
  const tab = (name: string) => dialog.getByRole("tab", { name });

  await expect(tab("인증")).toHaveAttribute("aria-disabled", "true");
  await tab("인증").click({ force: true });
  await expect(dialog.getByRole("alert")).toHaveText("지금 항목을 입력하고 '다음'을 누르세요.");
  await expect(tab("연결")).toHaveAttribute("aria-selected", "true");

  const host = dialog.getByPlaceholder("10.0.1.21 또는 example.com");
  await host.fill("e2e.internal");
  await dialog.getByRole("button", { name: "다음" }).click();
  await dialog.getByRole("textbox", { name: "사용자", exact: true }).fill("tester");
  await dialog.getByRole("button", { name: "다음" }).click();
  await expect(tab("표시")).toHaveAttribute("aria-selected", "true");

  // 지나온 항목으로는 자유롭게 간다.
  await tab("연결").click();
  await expect(tab("연결")).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  // 돌아가서 필수 칸을 지우면 앞으로 건너뛸 수 없다.
  await host.fill("");
  await tab("표시").click();
  await expect(dialog.getByRole("alert")).toHaveText("호스트를 입력하세요.");
  await expect(tab("연결")).toHaveAttribute("aria-selected", "true");
  await host.fill("e2e.internal");
  await tab("표시").click();
  await expect(tab("표시")).toHaveAttribute("aria-selected", "true");
  // 아직 안 간 항목은 막힌다.
  await tab("기록").click({ force: true });
  await expect(dialog.getByRole("alert")).toHaveText("지금 항목을 입력하고 '다음'을 누르세요.");
});

test("그룹은 목록에서 고르거나 새로 쓰고, 왼쪽에서 접고 펼친다", async ({ page }) => {
  await createVault(page);
  const editor = page.locator(".session-editor");
  const setGroup = async (name: string, group: string, pick: boolean) => {
    await page.getByRole("button", { name: `${name} 편집` }).click();
    await editor.getByRole("tab", { name: "표시" }).click();
    const field = editor.getByRole("combobox", { name: "그룹" });
    if (pick) {
      await field.click();
      await page.getByRole("option", { name: group }).click();
    } else {
      await field.fill(group);
    }
    await expect(field).toHaveValue(group);
    await editor.getByRole("button", { name: "저장", exact: true }).click();
    await expect(editor).toHaveCount(0);
  };
  await setGroup("dev-box", "개발", false);
  await setGroup("localhost", "개발", true);

  const toggle = page.locator(".group-toggle", { hasText: "개발" });
  const row = page.locator(".session-row", { hasText: "dev-box" });
  await expect(row).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(row).toHaveCount(0);
  // 검색하면 접힌 그룹도 보인다.
  await page.getByPlaceholder("세션 검색").fill("dev");
  await expect(row).toBeVisible();
  await page.getByPlaceholder("세션 검색").fill("");
  await expect(row).toHaveCount(0);
  await toggle.click();
  await expect(row).toBeVisible();
});

test("저장된 비밀번호가 틀려 다시 입력해 붙으면 그 값으로 바꾸고, 편집 창에서 볼 수 있다", async ({ page }) => {
  await createVault(page);
  await page.getByTitle("dev-box").first().click();
  await expect(terminal(page)).toContainText("처음 연결하는 서버");
  await page.keyboard.type("yes");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("비밀번호가 맞지 않습니다.");
  await page.keyboard.type("fresh-pw");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("✓ 보관함의 비밀번호를 새로 입력한 값으로 업데이트했습니다.");
  await expect(terminal(page)).toContainText("dev-box $");

  await page.getByRole("button", { name: "dev-box 편집" }).click();
  const editor = page.locator(".session-editor");
  await editor.getByRole("tab", { name: "인증" }).click();
  const field = editor.locator(".password-input input");
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveValue("fresh-pw");
  await editor.getByRole("button", { name: "보기" }).click();
  await expect(field).toHaveAttribute("type", "text");
  await expect(field).toHaveValue("fresh-pw");
  await editor.getByRole("button", { name: "숨기기" }).click();
  await expect(field).toHaveAttribute("type", "password");
});

test("사용자 없이 저장한 세션은 연결할 때 사용자와 비밀번호를 묻는다", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "새 세션" }).click();
  const dialog = page.locator(".session-editor");
  await dialog.getByPlaceholder("10.0.1.21 또는 example.com").fill("nouser.internal");
  await dialog.getByRole("button", { name: "다음" }).click();
  // 사용자를 비워도 넘어간다.
  await dialog.getByRole("button", { name: "다음" }).click();
  await expect(dialog.getByRole("tab", { name: "표시" })).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("button", { name: "다음" }).click();
  await dialog.getByRole("button", { name: "다음" }).click();
  await dialog.getByRole("button", { name: "저장하고 연결" }).click();
  await expect(dialog).toHaveCount(0);

  await expect(terminal(page)).toContainText("처음 연결하는 서버");
  await page.keyboard.type("yes");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("사용자 (ESC로 취소)");
  await page.keyboard.type("alice");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("alice");
  await expect(terminal(page)).toContainText("비밀번호 (ESC로 취소)");
  await page.keyboard.type("test-only");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("이 비밀번호를 보관함에 저장할까요?");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("nouser.internal $");
});

test("바로 접속을 끄면 비밀번호를 지우고, 연결할 때마다 묻기만 한다", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "dev-box 편집" }).click();
  const editor = page.locator(".session-editor");
  await editor.getByRole("tab", { name: "인증" }).click();
  const quick = editor.getByRole("checkbox", { name: /바로 접속/ });
  await expect(quick).toBeChecked();
  const pw = editor.locator(".password-input input");
  await expect(pw).toBeEnabled();
  await quick.uncheck();
  // 끄면 아래 인증 항목을 모두 막고 비워 보인다.
  await expect(pw).toBeDisabled();
  await expect(pw).toHaveValue("");
  const user = editor.getByRole("textbox", { name: "사용자", exact: true });
  await expect(user).toBeDisabled();
  await expect(user).toHaveValue("");
  await expect(editor.getByRole("button", { name: "키 파일" })).toBeDisabled();
  await editor.getByRole("button", { name: "저장", exact: true }).click();
  await expect(editor).toHaveCount(0);

  await page.getByTitle("dev-box").first().click();
  await page.keyboard.type("yes");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("사용자 (ESC로 취소)");
  await page.keyboard.type("dev");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("비밀번호 (ESC로 취소)");
  await expect(terminal(page)).not.toContainText("비밀번호가 맞지 않습니다.");
  await page.keyboard.type("any-pw");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("dev-box $");
  await expect(terminal(page)).not.toContainText("비밀번호를 보관함에 저장");

  // 다시 열면 체크가 꺼져 있고 비밀번호 칸은 비어 있다.
  await page.getByRole("button", { name: "dev-box 편집" }).click();
  await editor.getByRole("tab", { name: "인증" }).click();
  await expect(quick).not.toBeChecked();
  await expect(editor.locator(".password-input input")).toHaveValue("");
});

test("비밀번호 칸을 비우고 저장하면 저장된 비밀번호를 지운다", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "dev-box 편집" }).click();
  const editor = page.locator(".session-editor");
  await editor.getByRole("tab", { name: "인증" }).click();
  const field = editor.locator(".password-input input");
  await expect(field).toHaveValue("old-wrong");
  await field.fill("");
  await editor.getByRole("button", { name: "저장", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.getByRole("button", { name: "dev-box 편집" }).click();
  await editor.getByRole("tab", { name: "인증" }).click();
  await expect(field).toHaveValue("");
});

test("호스트 키 확인은 ESC로 취소한다", async ({ page }) => {
  await createVault(page);
  await page.getByTitle("prod-web-01 연결").click();
  await expect(terminal(page)).toContainText("ESC로 취소");
  await page.keyboard.press("Escape");
  await expect(terminal(page)).toContainText("연결을 취소했습니다");
});

test("여러 줄 붙여넣기는 먼저 묻고 거절하면 입력하지 않는다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  const paste = (text: string) =>
    page.locator(".xterm-helper-textarea").last().evaluate((el, value) => {
      const data = new DataTransfer();
      data.setData("text/plain", value);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
  let asked = "";
  page.once("dialog", async (d) => {
    asked = d.message();
    await d.dismiss();
  });
  await paste("echo one\nrm -rf x\n");
  await expect.poll(() => asked).toContain("2줄");
  await expect(terminal(page)).not.toContainText("rm -rf");
});

test("한글 조합 입력은 완성된 글자로 한 번만 보낸다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  const sent = await page.locator(".xterm-helper-textarea").last().evaluate(async (el) => {
    const { api } = await import("/src/lib/api.ts" as string);
    const out: string[] = [];
    api.termWrite = async (_id: string, data: string) => void out.push(data);
    const ta = el as HTMLTextAreaElement;
    ta.focus();
    ta.value = "";
    ta.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
    for (const step of ["ㅎ", "하", "한", "한ㄱ", "한그", "한글"]) {
      ta.value = step;
      ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: step }));
      ta.dispatchEvent(new InputEvent("input", { data: step, inputType: "insertCompositionText", isComposing: true }));
    }
    ta.dispatchEvent(new CompositionEvent("compositionend", { data: "한글" }));
    await new Promise((r) => setTimeout(r, 100));
    return out;
  });
  expect(sent.join("")).toContain("한글");
  expect(sent.join("")).not.toContain("ㅎ");
});

// 조합 이벤트를 쓰는 입력기가 조합 중에 실제 키 코드(229가 아닌)를 보내는 경우.
// (맥 시스템 한글 입력기는 조합 이벤트를 쓰지 않는다. 아래 "맥 한글 입력기" 테스트를 보라.)
async function typeHangulLikeWebKit(page: Page, steps: [string, string][], end: string, shiftEnterBeforeEnd: boolean) {
  return page.locator(".xterm-helper-textarea").last().evaluate(
    async (el, { steps, end, shiftEnterBeforeEnd }) => {
      const { api } = await import("/src/lib/api.ts" as string);
      const out: string[] = [];
      api.termWrite = async (_id: string, data: string) => void out.push(data);
      const ta = el as HTMLTextAreaElement;
      ta.focus();
      ta.value = "";
      const tick = () => new Promise((r) => setTimeout(r, 5));
      let composing = false;
      for (const [key, value] of steps) {
        // 조합을 시작하는 첫 키는 229로 오고, 조합 중인 키는 실제 키 코드(65 등)로 온다.
        const keyCode = composing ? key.toUpperCase().charCodeAt(0) : 229;
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: composing ? key : "Process", keyCode, bubbles: true, cancelable: true, isComposing: composing }));
        if (!composing) {
          ta.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
          composing = true;
        }
        ta.value = value;
        ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: value }));
        ta.dispatchEvent(new InputEvent("input", { data: value, inputType: "insertCompositionText", isComposing: true }));
        await tick();
      }
      if (shiftEnterBeforeEnd) {
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, shiftKey: true, bubbles: true, cancelable: true }));
      }
      ta.value = end;
      ta.dispatchEvent(new CompositionEvent("compositionend", { data: end }));
      await new Promise((r) => setTimeout(r, 150));
      return out.join("");
    },
    { steps, end, shiftEnterBeforeEnd },
  );
}

/** 맥에서 연 것처럼 한다(맥에서만 붙는 한글 처리를 시험할 때) */
async function pretendMac(page: Page) {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" }));
}

// 조합 이벤트를 쓰는 입력기는 맥(구름 입력기 등)에서도 맥 한글 처리와 상관없이 그대로 돼야 한다.
for (const mac of [false, true]) {
  const on = mac ? " (맥)" : "";
  test(`한글 조합 중 키 코드가 229가 아니어도 자모가 잘리지 않는다${on}`, async ({ page }) => {
    if (mac) await pretendMac(page);
    await createVault(page);
    await openLocal(page);
    // 가 → 간 → 가나(앞 글자 확정 없이 한 조합 안에서) → 가낟 → 가나다
    const sent = await typeHangulLikeWebKit(page, [["r", "ㄱ"], ["k", "가"], ["s", "간"], ["k", "가나"], ["e", "가낟"], ["k", "가나다"]], "가나다", false);
    expect(sent).toBe("가나다");
  });

  test(`한글 조합 중 Shift+Enter는 마지막 글자를 보낸 뒤에 줄을 바꾼다${on}`, async ({ page }) => {
    if (mac) await pretendMac(page);
    await createVault(page);
    await openLocal(page);
    const sent = await typeHangulLikeWebKit(page, [["e", "ㄷ"], ["k", "다"]], "다", true);
    expect(sent).toBe("다\x1b\r");
  });
}

test("맥 한글 입력기(조합 이벤트 없이 글자를 바꿔 끼움)도 완성된 글자로 보내고, 조합 중인 글자를 커서 자리에 보여 준다", async ({ page }) => {
  await pretendMac(page);
  await createVault(page);
  await openLocal(page);
  const r = await page.locator(".xterm-helper-textarea").last().evaluate(async (el) => {
    const { api } = await import("/src/lib/api.ts" as string);
    const out: string[] = [];
    api.termWrite = async (_id: string, data: string) => void out.push(data);
    const ta = el as HTMLTextAreaElement;
    ta.focus();
    const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
    const view = () => {
      const v = [...document.querySelectorAll<HTMLElement>(".composition-view")].pop()!;
      return v.classList.contains("active") ? v.textContent : "";
    };
    // 입력기가 입력 칸을 바꾼다. 새 글자는 끝에 넣고, 다시 조합한 글자는 마지막 글자를 바꿔 끼운다.
    const edit = (inputType: string, data: string) => {
      ta.value = inputType === "insertText" ? ta.value + data : ta.value.slice(0, -1) + data;
      ta.dispatchEvent(new InputEvent("input", { inputType, data, bubbles: true, composed: true }));
    };
    const key = (type: string, k: string, keyCode: number, init: KeyboardEventInit = {}) =>
      ta.dispatchEvent(new KeyboardEvent(type, { key: k, keyCode, bubbles: true, cancelable: true, composed: true, ...init }));
    // 입력기가 처리하지 않은 키(스페이스, Enter): keydown → keypress(글자 키) → input → keyup
    const press = (k: string, keyCode: number, text: string | null, init: KeyboardEventInit = {}) => {
      key("keydown", k, keyCode, init);
      if (text) {
        key("keypress", k, keyCode, { charCode: text.charCodeAt(0), ...init });
        edit("insertText", text);
      }
      key("keyup", k, keyCode, init);
    };
    // 자모 하나: 실제 맥 WebKit처럼 입력이 먼저 오고 키 코드 229인 keydown이 뒤따른다.
    // keyup은 빠르게 칠 때처럼 다음 입력 뒤로 미룰 수 있다.
    let lastUp: string | null = null;
    const jamo = async (k: string, fast: boolean, ...edits: [string, string][]) => {
      for (const [t, d] of edits) edit(t, d);
      if (lastUp) key("keyup", lastUp, 229);
      key("keydown", k, 229);
      lastUp = k;
      if (!fast) {
        key("keyup", k, 229);
        lastUp = null;
      }
      await wait(5);
    };
    const T = "insertText";
    const R = "insertReplacementText";
    const views: string[] = [];
    // 가나다: 천천히
    await jamo("ㄱ", false, [T, "ㄱ"]);
    await jamo("ㅏ", false, [R, "가"]);
    await jamo("ㄴ", false, [R, "간"]);
    views.push(view());
    // 조합 중인 글자는 xterm 입력 칸(입력기 후보 창이 붙는 자리)과 같은 커서 자리에 그린다.
    const v = [...document.querySelectorAll<HTMLElement>(".composition-view")].pop()!;
    const at = [v.style.left, v.style.top, ta.style.left, ta.style.top].map(parseFloat);
    await jamo("ㅏ", false, [R, "가"], [T, "나"]);
    await jamo("ㄷ", false, [R, "낟"]);
    await jamo("ㅏ", false, [R, "나"], [T, "다"]);
    views.push(view());
    const slow = out.join("");
    press(" ", 32, " ");
    // 안녕: 빠르게(앞 키를 떼기 전에 다음 입력이 온다)
    await jamo("ㅇ", true, [T, "ㅇ"]);
    await jamo("ㅏ", true, [R, "아"]);
    await jamo("ㄴ", true, [R, "안"]);
    await jamo("ㄴ", true, [T, "ㄴ"]);
    await jamo("ㅕ", true, [R, "녀"]);
    await jamo("ㅇ", true, [R, "녕"]);
    if (lastUp) key("keyup", lastUp, 229);
    lastUp = null;
    // Shift+Enter: 마지막 글자 뒤에 줄바꿈. 그다음 글자는 줄바꿈 뒤에.
    press("Enter", 13, null, { shiftKey: true });
    await jamo("ㄱ", false, [T, "ㄱ"]);
    await jamo("ㅏ", false, [R, "가"]);
    // 메뉴로 붙여넣어도 조합 중이던 글자가 먼저 간다.
    const clip = new DataTransfer();
    clip.setData("text/plain", "x");
    ta.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true, composed: true }));
    press("Enter", 13, null);
    await wait(50);
    views.push(view());
    return { slow, sent: out.join(""), views, at };
  });
  expect(r.slow).toBe("가나");
  expect(r.sent).toBe("가나다 안녕\x1b\r가x\r");
  expect(r.views).toEqual(["간", "다", ""]);
  const [vl, vt, tl, tt] = r.at;
  expect(vl).toBeGreaterThan(0);
  expect(Math.abs(vl - tl)).toBeLessThan(0.5);
  expect(Math.abs(vt - tt)).toBeLessThan(0.5);
});

test("맥 한글 입력기: 위로 올려 보던 중에 한글을 치면 맨 아래로 내려가 조합 중인 글자를 보여 준다", async ({ page }) => {
  await pretendMac(page);
  await createVault(page);
  await openLocal(page);
  // 줄을 많이 찍어 첫 프롬프트를 화면 밖으로 밀어낸 뒤, 위로 올려 다시 본다.
  for (let i = 0; i < 60; i++) await page.keyboard.press("Enter");
  await expect(terminal(page)).not.toContainText("localhost $");
  await page.keyboard.press("Shift+PageUp");
  await page.keyboard.press("Shift+PageUp");
  await expect(terminal(page)).toContainText("localhost $");
  const shown = await page.locator(".xterm-helper-textarea").last().evaluate((el) => {
    const ta = el as HTMLTextAreaElement;
    ta.value += "ㄱ";
    ta.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "ㄱ", bubbles: true, composed: true }));
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ㄱ", keyCode: 229, bubbles: true, cancelable: true, composed: true }));
    const v = [...document.querySelectorAll<HTMLElement>(".composition-view")].pop()!;
    return v.classList.contains("active") ? v.textContent : "";
  });
  expect(shown).toBe("ㄱ");
  await expect(terminal(page)).not.toContainText("localhost $");
});

test("SSH 서버 답이 늦어도 친 글자를 먼저 흐리게 보여 주고, 비밀번호는 보여 주지 않는다", async ({ page }) => {
  await createVault(page);
  await page.getByTitle("prod-web-01 연결").click();
  await expect(terminal(page)).toContainText("처음 연결하는 서버");
  await page.keyboard.type("yes");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("prod-web-01 $");
  // 느린 서버: 친 글자를 1.5초 뒤에 돌려준다.
  await page.evaluate(() => ((window as unknown as { __echoDelay: number }).__echoDelay = 1500));
  const typed = page.locator(".typeahead .typed");
  const shown = () => typed.allTextContents().then((t) => t.join(""));
  const line = () => terminal(page).locator("div").filter({ hasText: "prod-web-01 $" }).last();

  // 줄의 첫 글자는 서버가 돌려주는지 모르니 보여 주지 않는다.
  await page.keyboard.type("e");
  await page.waitForTimeout(200);
  expect(await shown()).toBe("");
  await expect(line()).toHaveText(/\$ e\s*$/);

  // 서버가 돌려주는 줄이면 바로 보여 준다(서버 답보다 먼저).
  await page.keyboard.type("cho 한");
  await expect.poll(shown, { timeout: 1000 }).toBe("cho한");
  await expect(page.locator(".typeahead .typeahead-cursor")).toHaveCount(1);
  await expect(line()).toHaveText(/\$ e\s*$/);
  // 서버가 그리면 걷는다.
  await expect(line()).toHaveText(/\$ echo 한\s*$/, { timeout: 4000 });
  await expect.poll(shown).toBe("");
  await expect(page.locator(".typeahead > *")).toHaveCount(0);

  // 지우기도 미리 보여 준다(한글은 두 칸을 비운다).
  await page.keyboard.press("Backspace");
  await expect(page.locator(".typeahead .typeahead-cursor")).toHaveCount(1);
  await expect(line()).toHaveText(/\$ echo 한\s*$/);
  await expect(line()).toHaveText(/\$ echo\s*$/, { timeout: 4000 });
  await expect(page.locator(".typeahead > *")).toHaveCount(0);

  // 한글 조합: 확정한 글자(가)는 미리 보여 주고, 조합 중인 글자(나)는 그 뒤에 보인다.
  const shift = await page.locator(".xterm-helper-textarea").last().evaluate(async (el) => {
    const ta = el as HTMLTextAreaElement;
    const tick = () => new Promise((r) => setTimeout(r, 30));
    const compose = async (steps: string[]) => {
      const before = ta.value;
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", keyCode: 229, bubbles: true, cancelable: true }));
      ta.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
      for (const step of steps) {
        ta.value = before + step;
        ta.dispatchEvent(new CompositionEvent("compositionupdate", { data: step }));
        ta.dispatchEvent(new InputEvent("input", { data: step, inputType: "insertCompositionText", isComposing: true }));
        await tick();
      }
    };
    ta.focus();
    await compose(["ㄱ", "가"]);
    ta.dispatchEvent(new CompositionEvent("compositionend", { data: "가" }));
    await tick();
    await compose(["ㄴ", "나"]);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const view = document.querySelectorAll<HTMLElement>(".composition-view");
    return view[view.length - 1].style.transform;
  });
  await expect.poll(shown).toBe("가");
  expect(shift).toMatch(/^translateX\([1-9][\d.]*px\)$/);
  await expect(line()).toHaveText(/\$ echo 가\s*$/, { timeout: 4000 });
  await page.locator(".xterm-helper-textarea").last().evaluate((el) => el.dispatchEvent(new CompositionEvent("compositionend", { data: "나" })));
  await expect(line()).toHaveText(/\$ echo 가나\s*$/, { timeout: 4000 });

  // 비밀번호처럼 서버가 글자를 돌려주지 않으면 보여 주지 않는다.
  await page.keyboard.press("Enter");
  await expect(terminal(page).locator("div").filter({ hasText: /^\$\s*$/ })).toHaveCount(1, { timeout: 4000 });
  await page.keyboard.type("pw");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("Password:", { timeout: 4000 });
  await page.keyboard.type("secret");
  for (let i = 0; i < 6; i++) {
    expect(await shown()).toBe("");
    await page.waitForTimeout(150);
  }
  await expect(terminal(page)).not.toContainText("secret");
  await expect(page.locator(".typeahead > *")).toHaveCount(0);
});

test("~/.ssh/config에서 없는 호스트만 가져온다", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "내보내기·가져오기" }).click();
  await page.locator(".settings-panel").getByRole("button", { name: "호스트 가져오기" }).click();
  const dialog = page.getByRole("dialog", { name: "~/.ssh/config 가져오기" });
  await expect(dialog.getByText("이미 있음")).toBeVisible();
  await dialog.getByRole("button", { name: "2개 가져오기" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "닫기", exact: true }).first().click();
  await expect(page.locator(".session .name", { hasText: "staging" })).toBeVisible();
  await expect(page.locator(".session .name", { hasText: "bastion" })).toBeVisible();
});

test("영어 화면에는 한글이 남지 않는다", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sshbook.language", "en"));
  await page.goto("/");
  const fields = page.locator('input[type="password"]');
  await fields.nth(0).fill(MASTER);
  await fields.nth(1).fill(MASTER);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("button", { name: "New session" })).toBeVisible();

  // 언어 이름과 글꼴 미리보기의 한글 예시만 그대로 둔다.
  const korean = () =>
    page.evaluate(() => {
      const text = document.body.innerText.replaceAll("한국어", "").replace(/배포 로그|가나/g, "");
      const attrs = [...document.querySelectorAll("[placeholder],[title],[aria-label]")].flatMap((el) =>
        ["placeholder", "title", "aria-label"].map((a) => el.getAttribute(a) ?? ""),
      );
      return [...text.split("\n"), ...attrs].filter((s) => /[가-힣]/.test(s));
    });
  expect(await korean()).toEqual([]);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  for (const tab of await page.getByRole("tab").all()) {
    await tab.click();
    expect(await korean(), await tab.innerText()).toEqual([]);
  }
  await page.locator(".settings-dialog").getByRole("button", { name: "Close", exact: true }).last().click();

  // 새 세션은 순서대로만 넘어가므로 필수 칸을 채우며 '다음'으로 모든 항목을 본다.
  await page.getByRole("button", { name: "New session" }).click();
  const editor = page.locator(".session-editor");
  await editor.getByRole("button", { name: "Next" }).click();
  expect(await korean(), "connect error").toEqual([]);
  for (const value of ["e2e.internal", "tester", "", "", ""]) {
    const current = await editor.getByRole("tab", { selected: true }).innerText();
    expect(await korean(), current).toEqual([]);
    if (value) await editor.locator("#se-panel input:not([type=checkbox])").first().fill(value);
    const next = editor.getByRole("button", { name: "Next" });
    if (await next.count()) await next.click();
  }
  await expect(editor.getByRole("tab", { name: "Logs" })).toHaveAttribute("aria-selected", "true");
  await page.locator(".session-editor").getByRole("button", { name: "Cancel" }).click();

  await page.getByTitle("prod-web-01").first().click();
  await expect(terminal(page)).toContainText("First connection");
  await expect(terminal(page)).toContainText("Esc to cancel");
  await page.keyboard.press("Escape");
  await expect(terminal(page)).toContainText("Connection cancelled.");
  expect(await korean()).toEqual([]);
});

test("ESC는 초점이 터미널에 있어도 맨 위 모달만 닫고 셸로 보내지 않는다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  const sent = await page.evaluateHandle(async () => {
    const { api } = await import("/src/lib/api.ts" as string);
    const out: string[] = [];
    api.termWrite = async (_id: string, data: string) => void out.push(data);
    return out;
  });
  const settings = page.locator(".settings-dialog");
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "보안" }).click();
  await page.getByRole("button", { name: "알려진 서버 관리" }).click();
  const known = page.getByRole("dialog", { name: "알려진 서버" });
  await expect(known).toBeVisible();

  await page.locator(".xterm-helper-textarea").last().focus();
  await page.keyboard.press("Escape");
  await expect(known).toHaveCount(0);
  await expect(settings).toBeVisible();

  // 열린 드롭다운은 목록만 닫는다.
  await page.locator(".settings-panel .dropdown").first().click();
  await expect(page.locator(".dropdown-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".dropdown-menu")).toHaveCount(0);
  await expect(settings).toBeVisible();

  await page.locator(".xterm-helper-textarea").last().focus();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  expect(await sent.evaluate((o) => o.join(""))).not.toContain("\x1b");

  for (const open of ["새 세션"]) {
    await page.getByRole("button", { name: open }).click();
    await expect(page.locator(".session-editor")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".session-editor")).toHaveCount(0);
  }
});

test("세션을 다시 누르면 열린 탭으로 가고, 오른쪽 클릭 메뉴로는 새 탭을 더한다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  const tabs = page.locator(".gtab:not(.stack-chip)");
  await expect(tabs).toHaveCount(1);
  await page.getByTitle(/^localhost 연결/).click();
  await expect(tabs).toHaveCount(1);

  await page.locator(".session-row", { hasText: "localhost" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "새 탭으로 열기" }).click();
  await expect(tabs).toHaveCount(2);

  // 다른 탭(새 로컬 셸)에 있다가 세션을 누르면 그 세션의 탭으로 돌아온다.
  await page.getByRole("button", { name: "이 칸에 새 탭 (로컬 셸)" }).click();
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(2)).toHaveClass(/selected/);
  await page.getByTitle(/^localhost 연결/).click();
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(2)).not.toHaveClass(/selected/);
});

test("사이드바 세션을 휠 클릭하면 열린 탭이 있어도 새 탭을 연다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  const tabs = page.locator(".gtab:not(.stack-chip)");
  await expect(tabs).toHaveCount(1);
  await page.getByTitle(/^localhost 연결/).click({ button: "middle" });
  await expect(tabs).toHaveCount(2);
});

test("사이드바 세션과 그룹을 끌어서 순서와 그룹을 바꾸고, 잠갔다 열어도 남는다", async ({ page }) => {
  await createVault(page);
  const names = () => page.locator(".session-row .name").allTextContents();
  const titles = () => page.locator(".group-toggle > span:nth-child(2)").allTextContents();
  /** from을 to의 위쪽(top) 또는 아래쪽 끝 근처로 끌어다 놓는다 */
  const drag = async (from: Locator, to: Locator, where: "top" | "bottom") => {
    const a = (await from.boundingBox())!;
    const b = (await to.boundingBox())!;
    await page.mouse.move(a.x + 20, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 20, a.y + a.height / 2 + 8, { steps: 3 });
    const y = where === "top" ? b.y + 3 : b.y + b.height - 3;
    await page.mouse.move(b.x + 20, y, { steps: 6 });
    await page.mouse.up();
  };
  const row = (name: string) => page.locator(".session-row", { hasText: name });

  await expect.poll(names).toEqual(["dev-box", "localhost", "prod-web-01"]);
  await drag(row("prod-web-01"), row("dev-box"), "top");
  await expect.poll(names).toEqual(["prod-web-01", "dev-box", "localhost"]);
  // 끌어다 놓은 것은 클릭(연결)으로 치지 않는다.
  await expect(page.locator(".gtab:not(.stack-chip)")).toHaveCount(0);

  // 그룹 두 개를 만든다: 가나다순이면 개발 → 운영
  const editor = page.locator(".session-editor");
  for (const [name, group] of [["dev-box", "운영"], ["localhost", "개발"]]) {
    await page.getByRole("button", { name: `${name} 편집` }).click();
    await editor.getByRole("tab", { name: "표시" }).click();
    await editor.getByRole("combobox", { name: "그룹" }).fill(group);
    await editor.getByRole("button", { name: "저장", exact: true }).click();
    await expect(editor).toHaveCount(0);
  }
  await expect.poll(async () => (await titles()).length).toBe(3);
  const before = await titles();
  expect(before.slice(0, 2).sort()).toEqual(["개발", "운영"]);

  // 그룹 순서: 두 번째 그룹을 첫 그룹 위로
  const title = (t: string) => page.locator(".section-title", { hasText: t });
  await drag(title(before[1]), title(before[0]), "top");
  await expect.poll(titles).toEqual([before[1], before[0], "그룹 없음"]);
  // 그룹 바꾸기: prod-web-01을 '개발' 그룹 제목 위에 놓으면 그 그룹 끝으로
  await drag(row("prod-web-01"), title("개발"), "bottom");
  await expect.poll(titles).toEqual([before[1], before[0]]);
  await expect(page.locator('[data-group="개발"] .session-row .name')).toHaveText(["localhost", "prod-web-01"]);

  // 검색 중에는 끌지 않는다
  await page.getByPlaceholder("세션 검색").fill("o");
  const snapshot = await names();
  await drag(row("localhost"), row("dev-box"), "top");
  await expect.poll(names).toEqual(snapshot);
  await page.getByPlaceholder("세션 검색").fill("");

  // 탭이 없으면 확인 없이 바로 잠근다.
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "보안" }).click();
  await page.getByRole("button", { name: "잠그기", exact: true }).click();
  await page.locator('input[type="password"]').fill(MASTER);
  await page.getByRole("button", { name: "잠금 해제", exact: true }).click();
  await expect.poll(titles).toEqual([before[1], before[0]]);
  await expect(page.locator('[data-group="개발"] .session-row .name')).toHaveText(["localhost", "prod-web-01"]);
});

test("세션이나 탭을 끄는 동안 잡은 것이 들어 올린 그림자를 드리운 채 커서를 따라온다", async ({ page }) => {
  await createVault(page);
  /** 그림자가 커지는 짧은 애니메이션이 끝난 뒤의 그림자 */
  const shadowOf = (ghost: Locator) =>
    ghost.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished));
      return getComputedStyle(el).boxShadow;
    });

  // 세션 줄: 잡은 줄을 본뜬 그림이 잡은 자리 그대로 커서를 따라온다.
  const row = page.locator(".session-row", { hasText: "localhost" }).first();
  const b = (await row.boundingBox())!;
  await page.mouse.move(b.x + 40, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 44, b.y + b.height / 2 + 30, { steps: 4 });
  const ghost = page.locator(".sidebar-ghost");
  await expect(ghost).toHaveCount(1);
  await expect(ghost).toContainText("localhost");
  const g = (await ghost.boundingBox())!;
  expect([Math.round(g.x - b.x), Math.round(g.y - b.y)]).toEqual([4, 30]);
  // 원래 자리는 흐리게 남는다.
  await expect(page.locator(".session-list .session-row.dragging")).toHaveCount(1);
  const lifted = await shadowOf(ghost);
  expect(lifted).not.toBe("none");
  await page.mouse.up();
  await expect(ghost).toHaveCount(0);

  // 탭도 같은 그림자를 드리운다.
  await page.getByTitle(/^dev-box 연결/).click();
  const tab = page.locator(".gtab:not(.stack-chip)").first();
  const t = (await tab.boundingBox())!;
  await page.mouse.move(t.x + 20, t.y + t.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + 90, t.y + t.height / 2 + 40, { steps: 4 });
  const tabGhost = page.locator(".drag-ghost");
  await expect(tabGhost).toBeVisible();
  expect(await shadowOf(tabGhost)).toBe(lifted);
  await page.mouse.up();
  await expect(tabGhost).toHaveCount(0);
});

test("세션 오른쪽 클릭 메뉴에서 세션을 제거한다", async ({ page }) => {
  await createVault(page);
  await page.locator(".session-row", { hasText: "prod-web-01" }).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.locator(".menu-title")).toHaveText("prod-web-01");
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("menuitem", { name: "제거…" }).click();
  await expect(page.locator(".session-row", { hasText: "prod-web-01" })).toHaveCount(0);
});

test("없는 무료 글꼴은 설정에서 바로 설치한다", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("sshbook.settings", JSON.stringify({ gpuRender: false, fontFamily: "D2Coding" }));
    // 이 PC에 D2Coding이 이미 있어도 '없음'으로 보이게 글자 폭을 늘 같게 잰다.
    CanvasRenderingContext2D.prototype.measureText = () => ({ width: 100 }) as TextMetrics;
  });
  await createVault(page);
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "화면" }).click();
  const box = page.locator(".font-missing");
  await expect(box).toContainText("D2Coding이(가) 이 PC에 없어");
  await box.getByRole("button", { name: "설치하기" }).click();
  // 미리보기 브라우저에는 실제로 설치되지 않으므로 다시 시작하라는 안내가 나온다.
  await expect(box).toContainText("다시 시작하면 적용됩니다");
  await expect(box.getByRole("button", { name: "다시 시작" })).toBeVisible();
});

test("파일 창에서 새 폴더를 만들고 이름을 바꾼다 (맥 웹뷰는 window.prompt가 없다)", async ({ page }) => {
  // window.prompt를 쓰면 실패하도록 막는다.
  await page.addInitScript(() => {
    window.prompt = () => {
      throw new Error("window.prompt 사용");
    };
  });
  await createVault(page);
  await page.getByTitle(/^prod-web-01 연결/).click();
  await expect(terminal(page)).toContainText("yes/no");
  await page.keyboard.type("yes");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("prod-web-01 $");
  await page.locator(".xterm-screen").last().click({ button: "right" });
  await page.getByRole("menuitem", { name: "파일 창 열기 (SFTP)" }).click();
  const panel = page.getByRole("complementary", { name: "원격 파일" });
  await expect(panel.getByRole("option").first()).toBeVisible();

  await panel.getByRole("button", { name: "새 폴더" }).click();
  await panel.getByRole("textbox", { name: "새 폴더 이름" }).fill("배포-기록");
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("option", { name: /배포-기록/ })).toBeVisible();

  await panel.getByRole("option", { name: /배포-기록/ }).hover();
  await panel.getByRole("button", { name: "배포-기록 이름 바꾸기" }).click();
  await panel.getByRole("textbox", { name: "새 이름" }).fill("배포-로그");
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("option", { name: /배포-로그/ })).toBeVisible();
  await expect(panel.getByRole("option", { name: /배포-기록/ })).toHaveCount(0);

  // Esc는 취소하고 파일 창은 닫지 않는다.
  await panel.getByRole("button", { name: "새 폴더" }).click();
  await panel.getByRole("textbox", { name: "새 폴더 이름" }).fill("만들지-않음");
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("option", { name: /만들지-않음/ })).toHaveCount(0);
});

test("설정의 기본 로컬 셸(WSL)로 로컬 셸 탭을 연다", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "터미널" }).click();
  const field = page.getByRole("combobox", { name: "기본 로컬 셸" });
  await field.click();
  // 이 PC에서 찾은 셸 목록에서 고른다.
  await page.getByRole("option", { name: "wsl.exe -d Ubuntu-24.04" }).click();
  await expect(field).toHaveValue("wsl.exe -d Ubuntu-24.04");
  await page.getByRole("button", { name: "닫기", exact: true }).first().click();
  await openLocal(page);

  const shells = await page.evaluate(async () => {
    const { api } = await import("/src/lib/api.ts" as string);
    const seen: (string | null | undefined)[] = [];
    const open = api.termOpen.bind(api);
    api.termOpen = (sid: string | null, c: number, r: number, o?: { shell?: string }) => {
      seen.push(sid === null ? o?.shell : `session:${sid}`);
      return open(sid, c, r, o);
    };
    (window as unknown as { __seen: unknown[] }).__seen = seen;
    return seen;
  });
  expect(shells).toEqual([]);
  await page.getByRole("button", { name: "이 칸에 새 탭 (로컬 셸)" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __seen: unknown[] }).__seen)).toEqual(["wsl.exe -d Ubuntu-24.04"]);
});

test("셸 출력의 링크를 누르면 브라우저로 연다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.keyboard.type("link");
  await page.keyboard.press("Enter");
  const row = page.locator(".xterm-rows").last().locator("> div", { hasText: "https://example.com/docs" });
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  // 링크 위로 마우스를 옮긴 뒤 누른다.
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  await page.mouse.click(box.x + 60, box.y + box.height / 2);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []))
    .toEqual(["https://example.com/docs?a=1&b=2"]);
});

test("마우스를 쓰는 프로그램(Claude Code) 안의 숨은 링크(OSC 8)와 글자 링크도 브라우저로 연다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.keyboard.type("osc8");
  await page.keyboard.press("Enter");
  const row = page.locator(".xterm-rows").last().locator("> div", { hasText: "Sign in here" });
  await expect(row).toBeVisible();
  const clickOn = async (text: string, fromRight: boolean) => {
    const span = row.locator("span", { hasText: text }).first();
    const r = (await span.boundingBox())!;
    const x = fromRight ? r.x + r.width - 12 : r.x + 12;
    const y = r.y + r.height / 2;
    await page.mouse.move(x - 4, y);
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
  };
  const opened = () => page.evaluate(() => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []);
  await clickOn("Sign in here", false);
  await expect.poll(opened).toEqual(["https://claude.ai/login?code=abc"]);
  await clickOn("example.com/plain", true);
  await expect.poll(opened).toEqual(["https://claude.ai/login?code=abc", "https://example.com/plain"]);
});

test("내보낸 book_settings.sshbook에 세션·그룹·설정이 함께 담기고, 가져오면 설정도 적용된다", async ({ page }) => {
  await createVault(page);
  const openSettings = async (tab: string) => {
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByRole("tab", { name: tab }).click();
  };
  const rightClick = page.getByRole("checkbox", { name: /오른쪽 클릭으로 붙여넣기/ });
  await openSettings("터미널");
  const before = await rightClick.isChecked();
  await rightClick.setChecked(!before);

  // 내보내기: 처음 보이는 이름은 book_settings.sshbook(바꿀 수 있다)
  let suggested = "";
  page.once("dialog", (d) => {
    suggested = d.defaultValue();
    void d.accept("내설정.sshbook");
  });
  await page.getByRole("tab", { name: "내보내기·가져오기" }).click();
  await page.getByRole("button", { name: "내보내기", exact: true }).click();
  await expect(page.getByText("세션·그룹·설정을 내보냈습니다: 내설정.sshbook")).toBeVisible();
  expect(suggested).toBe("book_settings.sshbook");
  const exported = await page.evaluate(() => (window as unknown as { __lastExport: { appSettings: string } }).__lastExport.appSettings);
  expect(JSON.parse(exported).settings.rightClickPaste).toBe(!before);

  // 다른 PC라고 치고 설정을 되돌린 뒤 잠그고, 그 파일을 가져온다.
  if (!(await page.getByRole("tab", { name: "터미널" }).isVisible())) await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "터미널" }).click();
  await rightClick.setChecked(before);
  await page.getByRole("tab", { name: "보안" }).click();
  await page.getByRole("button", { name: "잠그기", exact: true }).click();
  await page.getByRole("button", { name: "다른 PC의 보관함 파일 가져오기" }).click();
  page.once("dialog", (d) => void d.accept("내설정.sshbook"));
  await page.getByRole("button", { name: "파일 선택" }).click();
  await page.locator('input[type="password"]').fill(MASTER);
  await page.locator(".vault-card button.primary").click();
  await expect(page.getByText("가져온 설정을 적용했습니다.")).toBeVisible();
  await openSettings("터미널");
  await expect(rightClick).toBeChecked({ checked: !before });
});

test("설정의 가져오기: 추가하기는 없는 세션만 더하고 설정을 적용하며, 덮어쓰기도 고를 수 있다", async ({ page }) => {
  await createVault(page);
  const rightClick = page.getByRole("checkbox", { name: /오른쪽 클릭으로 붙여넣기/ });
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "터미널" }).click();
  const before = await rightClick.isChecked();
  await rightClick.setChecked(!before);
  // 내보낸 뒤 설정을 되돌린다(다른 PC라고 친다).
  page.once("dialog", (d) => void d.accept("book_settings.sshbook"));
  await page.getByRole("tab", { name: "내보내기·가져오기" }).click();
  await page.getByRole("button", { name: "내보내기", exact: true }).click();
  await expect(page.getByText(/세션·그룹·설정을 내보냈습니다/)).toBeVisible();
  if (!(await page.getByRole("tab", { name: "터미널" }).isVisible())) await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "터미널" }).click();
  await rightClick.setChecked(before);

  // 가져오기 → 추가하기(기본)
  await page.getByRole("tab", { name: "내보내기·가져오기" }).click();
  await page.getByRole("button", { name: "파일 가져오기", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: "가져오기" });
  await expect(dlg.getByRole("radio", { name: /추가하기/ })).toBeChecked();
  await expect(dlg.getByRole("button", { name: "추가하기", exact: true })).toBeDisabled();
  page.once("dialog", (d) => void d.accept("book_settings.sshbook"));
  await dlg.getByRole("button", { name: "파일 선택" }).click();
  await dlg.locator('input[type="password"]').fill("wrong");
  await dlg.getByRole("button", { name: "추가하기", exact: true }).click();
  await expect(dlg.getByRole("alert")).toContainText("비밀번호가 틀렸");
  await dlg.locator('input[type="password"]').fill(MASTER);
  await dlg.getByRole("button", { name: "추가하기", exact: true }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.getByText(/세션 1개, 그룹 0개, 명령 0개, 서버 키 0개를 더했습니다\. 이미 있는 세션이라 건너뛰었습니다: localhost, prod-web-01, dev-box. 가져온 설정을 적용했습니다\./)).toBeVisible();
  await expect(page.locator(".session-row", { hasText: "imported-box" })).toBeVisible();
  if (!(await page.getByRole("tab", { name: "터미널" }).isVisible())) await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "터미널" }).click();
  await expect(rightClick).toBeChecked({ checked: !before });

  // 덮어쓰기를 고르면 버튼도 바뀌고, 앱 설정은 빼고 가져올 수 있다.
  await page.getByRole("tab", { name: "내보내기·가져오기" }).click();
  await page.getByRole("button", { name: "파일 가져오기", exact: true }).click();
  page.once("dialog", (d) => void d.accept("book_settings.sshbook"));
  await dlg.getByRole("button", { name: "파일 선택" }).click();
  await dlg.locator('input[type="password"]').fill(MASTER);
  await dlg.getByRole("radio", { name: /덮어쓰기/ }).check();
  await dlg.getByRole("checkbox", { name: /앱 설정도 가져오기/ }).uncheck();
  await dlg.getByRole("button", { name: "덮어쓰기", exact: true }).click();
  await expect(page.getByText("보관함을 가져온 파일로 바꿨습니다. 마스터 비밀번호는 이제 그 파일의 비밀번호입니다.")).toBeVisible();
});

test("로컬 셸에 파일을 끌어다 놓으면 경로를 넣는다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  const slot = page.locator(".term-slot").first();
  const box = (await slot.boundingBox())!;
  await page.evaluate(
    ([x, y]) =>
      (window as unknown as { __sshbookDropFiles: (x: number, y: number, p: string[]) => Promise<void> }).__sshbookDropFiles(x, y, [
        "/Users/me/a.txt",
        "/Users/me/내 문서.txt",
      ]),
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  await expect(page.locator(".xterm-rows").first()).toContainText("/Users/me/a.txt '/Users/me/내 문서.txt'");
});

test("탭을 휠 클릭하면 닫는다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.getByRole("button", { name: "이 칸에 새 탭 (로컬 셸)" }).click();
  const tabs = page.locator(".gtab:not(.stack-chip)");
  await expect(tabs).toHaveCount(2);
  await tabs.first().click({ button: "middle" });
  const confirm = page.locator("[role=alertdialog] .danger-fill");
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect(tabs).toHaveCount(1);
});

test("Ctrl+C는 고른 글자가 있으면 복사한다", async ({ page, context, browserName }) => {
  test.skip(process.platform === "darwin" || browserName !== "chromium", "Windows·Linux 단축키");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await createVault(page);
  await openLocal(page);
  await page.evaluate(() => navigator.clipboard.writeText(""));
  // 마지막 줄(프롬프트 "localhost $")을 끌어서 고른다.
  const row = page.locator(".xterm-rows").last().locator("> div", { hasText: "localhost $" }).last();
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("Control+c");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("localhost");
  // 복사한 뒤에는 선택이 풀려서, 다음 Ctrl+C는 셸로 간다.
  await expect(page.locator(".xterm-selection div")).toHaveCount(0);
});

test("Shift+Enter는 명령을 실행하지 않고 줄을 바꾼다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.keyboard.type("echo a");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("b");
  await expect(terminal(page)).toContainText("> b");
});

test("GPU로 그려도 글자 칸은 실제 글자 폭과 반 픽셀 넘게 차이 나지 않는다(좁으면 글자가 겹쳐 뭉개진다)", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sshbook.settings", JSON.stringify({ gpuRender: true })));
  await createVault(page);
  await page.getByTitle("localhost 연결").click();
  const screen = page.locator(".xterm-screen").last();
  await expect(screen).toBeVisible();
  test.skip((await screen.locator("canvas").count()) === 0, "WebGL을 쓸 수 없는 환경");

  // 입력 위치(커서를 따라가는 textarea)가 글자 열 개만큼 움직인 거리로 칸 너비를 잰다.
  const input = page.locator(".xterm-helper-textarea").last();
  const left = () => input.evaluate((el) => parseFloat((el as HTMLElement).style.left) || 0);
  const settled = async () => {
    let last = NaN;
    await expect.poll(async () => last === (last = await left()), { intervals: [150] }).toBe(true);
    return last;
  };
  const cellWidth = async () => {
    await input.focus();
    await page.keyboard.type("x"); // 렌더러를 바꾼 뒤에도 입력 위치가 새 칸 너비로 맞춰지게 한 글자 먼저 친다
    const from = await settled();
    await page.keyboard.type("abcdefghij");
    return ((await settled()) - from) / 10;
  };

  const dpr = await page.evaluate(() => devicePixelRatio);
  const gpu = await cellWidth();
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "화면" }).click();
  await page.getByRole("checkbox", { name: /GPU로 그리기/ }).uncheck();
  await page.keyboard.press("Escape");
  await expect(screen.locator("canvas")).toHaveCount(0);
  // 기본(DOM) 방식은 글자 폭(소수)을 그대로 칸 너비로 쓴다.
  const dom = await cellWidth();

  expect(Number.isInteger(Math.round(gpu * dpr * 1000) / 1000)).toBe(true);
  expect(Math.abs(gpu - dom) * dpr).toBeLessThanOrEqual(0.5);
});

test("터미널 안 프로그램이 보낸 복사(OSC 52)를 클립보드에 넣는다", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "클립보드 권한");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await createVault(page);
  await openLocal(page);
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.keyboard.type("osc52");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("copied by app");
});

test("로컬 셸 메뉴에 지금 폴더 열기가 있다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.locator(".xterm-screen").last().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /지금 폴더를 (탐색기|Finder)에서 열기/ })).toBeEnabled();
});

test("설정에서 만든 빈 그룹은 사이드바에 '세션이 없습니다.'로 보이고 색을 바꿀 수 있다", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "설정", exact: true }).click();
  await page.getByRole("tab", { name: "그룹" }).click();
  await page.getByLabel("새 그룹 이름").fill("스테이징");
  await page.getByRole("button", { name: "그룹 만들기" }).click();
  await expect(page.getByLabel("스테이징 그룹 이름", { exact: true })).toHaveValue("스테이징");

  const group = page.locator(".session-list > div", { hasText: "스테이징" });
  await expect(group.locator(".group-empty")).toHaveText("세션이 없습니다.");
  // 새 그룹은 아직 안 쓴 첫 색(빨강)을 받는다. 다른 색으로 바꾸면 사이드바도 바뀐다.
  await expect(group).toHaveClass(/env-red/);
  await page.locator(".group-list li", { has: page.getByLabel("스테이징 그룹 이름", { exact: true }) }).getByRole("radio", { name: /파랑/ }).click();
  await expect(group).toHaveClass(/env-blue/);

  // 이름을 바꾸면 사이드바도 따라간다.
  const name = page.getByLabel("스테이징 그룹 이름", { exact: true });
  await name.fill("stage");
  await name.press("Enter");
  await expect(page.locator(".session-list .section-title", { hasText: "stage" })).toBeVisible();

  // 지우면 사라진다(세션이 없으니 묻지 않는다).
  await page.getByRole("button", { name: "stage 그룹 지우기" }).click();
  await expect(page.locator(".session-list .section-title", { hasText: "stage" })).toHaveCount(0);
});

test("인증·주소·폴더가 같은 세션은 사이드바에서 한 묶음으로 접혀 있다가 누르면 펼쳐지고, 다른 세션을 누르면 접힌다", async ({ page }) => {
  await createVault(page);
  // 같은 설정으로 복제하면 이름만 다른 같은 세션이 된다.
  await page.getByRole("button", { name: "prod-web-01 편집" }).click();
  await page.getByRole("button", { name: "복제", exact: true }).click();
  // 복제본 편집 창에는 같은 세션이 이미 있다고 알려 준다.
  await expect(page.locator(".twin-warning")).toContainText("이미 같은 세션이 있습니다: prod-web-01");
  await page.getByRole("button", { name: "취소", exact: true }).click();
  const head = page.locator(".stack-head .session");
  await expect(head).toHaveCount(1);
  await expect(head.locator(".stack-count")).toHaveText("2");
  await expect(head).toHaveAttribute("aria-expanded", "false");
  // 접혀 있을 때 묶음 안의 세션은 보이지 않는다.
  await expect(page.locator(".stack-inner .session-row").first()).not.toBeVisible();

  await head.click();
  await expect(head).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".stack-inner .session-row")).toHaveCount(2);
  await expect(page.locator(".stack-inner .session-row").nth(1)).toBeVisible();

  // 다른 세션을 누르면 접힌다.
  await page.getByTitle(/^localhost 연결/).click();
  await expect(head).toHaveAttribute("aria-expanded", "false");
});

test("같은 세션의 탭은 자동으로 모이고, 보지 않는 묶음은 한 칸으로 접혔다가 누르면 펼쳐진다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  const tabs = page.locator(".gtab:not(.stack-chip)");
  // localhost → 새 로컬 셸 → localhost 하나 더(휠 클릭): 같은 세션 탭이 나란히 모인다.
  await page.getByRole("button", { name: "이 칸에 새 탭 (로컬 셸)" }).click();
  await expect(tabs).toHaveCount(2);
  await page.getByTitle(/^localhost 연결/).click({ button: "middle" });
  await expect(tabs).toHaveCount(3);
  const ids = await tabs.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tabPane));
  const stack = page.locator(".gtab-stack");
  await expect(stack).toHaveCount(1);
  await expect(stack).toHaveClass(/open/);
  const inStack = await stack.locator(".gtab-stack-inner > .gtab").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tabPane));
  expect(inStack).toEqual(ids.slice(0, 2));

  // 다른 탭(로컬 셸)을 보면 localhost 묶음은 개수만 보이는 한 칸으로 접힌다.
  await tabs.nth(2).getByRole("tab").click();
  await expect(stack).not.toHaveClass(/open/);
  const chip = stack.locator(".stack-chip");
  await expect(chip.locator(".stack-count")).toHaveText("2");
  await expect(stack.locator(".gtab-stack-inner > .gtab").first()).not.toBeVisible();

  // 접힌 묶음을 누르면 펼쳐지고 그 세션의 탭으로 간다.
  await chip.getByRole("tab").click();
  await expect(stack).toHaveClass(/open/);
  await expect(stack.locator(".gtab.selected")).toHaveCount(1);
});

test("접힌 묶음을 누르면 맨 왼쪽 탭으로 가고, 끊긴 탭은 건너뛴다(사이드바에서 열린 탭으로 갈 때도)", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  // localhost → 새 로컬 셸 → localhost 하나 더: [localhost, localhost] 묶음 + 로컬 셸
  await page.getByRole("button", { name: "이 칸에 새 탭 (로컬 셸)" }).click();
  await page.getByTitle(/^localhost 연결/).click({ button: "middle" });
  const stack = page.locator(".gtab-stack");
  const inStack = stack.locator(".gtab-stack-inner > .gtab");
  await expect(inStack).toHaveCount(2);
  const [left, right] = await inStack.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tabPane!));
  const tab = (id: string) => page.locator(`.gtab:not(.stack-chip)[data-tab-pane="${id}"]`);
  const shell = page.locator(".group-tabs > .gtab:not(.stack-chip)");
  const chip = stack.locator(".stack-chip");
  const selected = () => stack.locator(".gtab.selected").getAttribute("data-tab-pane");
  /** 로컬 셸 탭을 봐서 묶음을 접는다 */
  const fold = async () => {
    await shell.getByRole("tab").click();
    await expect(stack).not.toHaveClass(/open/);
  };
  /** 보고 있는 탭에서 exit로 연결을 끊는다 */
  const hangUp = async (id: string) => {
    await page.locator(".xterm-helper-textarea").last().focus();
    await page.keyboard.type("exit");
    await page.keyboard.press("Enter");
    await expect(tab(id)).toHaveClass(/closed/);
  };
  await expect(tab(right)).toHaveClass(/selected/);
  await expect(tab(right)).not.toHaveClass(/closed/);

  // 마지막으로 본 탭(오른쪽)이 아니라 맨 왼쪽 탭으로 간다.
  await fold();
  await chip.getByRole("tab").click();
  await expect(stack).toHaveClass(/open/);
  await expect.poll(selected).toBe(left);

  // 맨 왼쪽 탭이 끊겨 있으면 끊기지 않은 탭으로 간다. 접힌 칸도 그 탭의 상태를 보인다.
  await hangUp(left);
  await fold();
  await expect(chip.locator(".status-dot")).toHaveClass(/live/);
  await chip.getByRole("tab").click();
  await expect.poll(selected).toBe(right);

  // 사이드바에서 세션을 눌러 열린 탭으로 갈 때도 끊긴 탭은 건너뛴다.
  await fold();
  await page.getByTitle(/^localhost 연결/).click();
  await expect.poll(selected).toBe(right);

  // 모두 끊겼으면 맨 왼쪽 탭으로 간다.
  await hangUp(right);
  await fold();
  await expect(chip.locator(".status-dot")).toHaveClass(/closed/);
  await chip.getByRole("tab").click();
  await expect.poll(selected).toBe(left);
});

test("스크립트 실행: 파일을 끌어다 놓아 내용을 넣고, 인자는 글자 그대로 넘기며, 비밀번호를 반드시 다시 묻는다", async ({ page }) => {
  await createVault(page);
  await page.locator(".session-row", { hasText: "prod-web-01" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "스크립트 실행…" }).click();
  const dlg = page.getByRole("dialog", { name: "스크립트 실행" });
  await expect(dlg.getByRole("checkbox", { name: /prod-web-01/ })).toBeChecked();
  await dlg.getByRole("checkbox", { name: /dev-box/ }).check();

  // .sh·.txt만 받는다.
  const body = dlg.getByRole("textbox", { name: "스크립트 내용" });
  const drop = async (path: string) => {
    const b = (await body.boundingBox())!;
    await page.evaluate(
      ([x, y, p]) => (window as unknown as { __sshbookDropFiles: (x: number, y: number, p: string[]) => Promise<void> }).__sshbookDropFiles(x as number, y as number, [p as string]),
      [b.x + b.width / 2, b.y + b.height / 2, path] as const,
    );
  };
  await drop(String.raw`C:\tools\setup.exe`);
  await expect(dlg.getByRole("alert")).toContainText(".sh 파일이나 .txt 파일만");
  await drop(String.raw`C:\tools\deploy.sh`);
  await expect(body).toHaveValue(/echo "hello \$1"/);
  await expect(dlg.getByRole("textbox", { name: "파일 이름" })).toHaveValue("deploy.sh");

  // 명령처럼 보이는 값도 스크립트가 받는 글자일 뿐이다.
  await dlg.getByPlaceholder(/예: deploy/).fill(`deploy "sudo ls -al /etc/passwd" '$(id)'`);
  await expect(dlg.locator(".arg-chip")).toHaveText(["$1 deploy", "$2 sudo ls -al /etc/passwd", "$3 $(id)"]);

  // 키로 로그인하는 서버(prod-web-01)가 있으면 마스터 비밀번호를 다시 입력해야 실행된다.
  const run = dlg.getByRole("button", { name: "실행 (2대)" });
  await expect(run).toBeDisabled();
  await dlg.locator('input[type="password"]').fill("wrong");
  await run.click();
  await expect(dlg.getByRole("alert")).toContainText("마스터 비밀번호가 맞지 않습니다");
  await dlg.locator('input[type="password"]').fill(MASTER);
  await run.click();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator(".gtab:not(.stack-chip)", { hasText: "▶ deploy.sh" })).toHaveCount(2);

  // 비밀번호로 로그인하는 서버(dev-box)는 저장된 비밀번호를 쓰지 않고 다시 묻고, 저장하자고 하지 않는다.
  await expect(terminal(page)).toContainText("처음 연결하는 서버");
  await page.keyboard.type("yes");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("비밀번호 (ESC로 취소)");
  await page.keyboard.type("server-pw");
  await page.keyboard.press("Enter");
  await expect(terminal(page)).toContainText("args: [deploy] [sudo ls -al /etc/passwd] [$(id)]");
  await expect(terminal(page)).not.toContainText("저장할까요");

  const runs = await page.evaluate(() => (window as unknown as { __scriptRuns: { args: string[]; name: string; sudoUser?: string }[] }).__scriptRuns);
  expect(runs.map((r) => r.args)).toContainEqual(["deploy", "sudo ls -al /etc/passwd", "$(id)"]);
  expect(runs.every((r) => r.name === "deploy.sh" && r.sudoUser === undefined)).toBe(true);
});

test("스크립트 실행: sudo 다른 사용자는 이름을 확인하고, 운영 서버는 한 번 더 확인한다", async ({ page }) => {
  await createVault(page);
  // dev-box를 운영(빨강)으로 바꾼다.
  await page.getByRole("button", { name: "dev-box 편집" }).click();
  const editor = page.locator(".session-editor");
  await editor.getByRole("tab", { name: "표시" }).click();
  await editor.getByRole("radio", { name: "빨강 (운영)" }).click();
  await editor.getByRole("button", { name: "저장", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.locator(".session-row", { hasText: "dev-box" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "스크립트 실행…" }).click();
  const dlg = page.getByRole("dialog", { name: "스크립트 실행" });
  await dlg.getByRole("textbox", { name: "스크립트 내용" }).fill("whoami");
  await dlg.getByRole("radio", { name: "sudo 다른 사용자" }).check();
  await dlg.getByRole("textbox", { name: "실행할 사용자" }).fill("app; rm -rf /");
  await dlg.getByRole("button", { name: "실행 (1대)" }).click();
  await expect(dlg.getByRole("alert")).toContainText("실행할 사용자 이름을 확인하세요");
  await expect(dlg.getByText(/sudo 비밀번호는 서버에서 반드시 다시 묻습니다/)).toBeVisible();
  await dlg.getByRole("textbox", { name: "실행할 사용자" }).fill("app");
  await dlg.getByRole("button", { name: "실행 (1대)" }).click();
  await expect(dlg.getByRole("alert")).toContainText("운영 서버에서 실행하는 것을 확인해 주세요");
  await dlg.getByRole("checkbox", { name: /운영 서버\(dev-box\)에서 실행하는 것을 확인했습니다/ }).check();
  await dlg.getByRole("button", { name: "실행 (1대)" }).click();
  await expect(dlg).toHaveCount(0);
  const runs = await page.evaluate(() => (window as unknown as { __scriptRuns?: { sudoUser?: string }[] }).__scriptRuns ?? []);
  // dev-box는 아직 호스트 키를 확인하는 중이라 실행 기록은 연결된 뒤에 생긴다.
  expect(runs.length).toBe(0);
  await expect(terminal(page)).toContainText("처음 연결하는 서버");
});

// ---- 탭 그룹(위쪽 막대) ----

const tabsOf = (page: Page) => page.locator(".gtab:not(.stack-chip)");
const groupChip = (page: Page, name: string) => page.locator(".tgroup", { hasText: name });
/** 위쪽 막대의 탭 그룹 단추. n을 주면 탭 수까지 맞아야 한다. */
const groupTab = (page: Page, name: string, n?: number) =>
  n === undefined ? page.getByRole("tab", { name: new RegExp(`^${name} · 탭 \\d+개$`) }) : page.getByRole("tab", { name: `${name} · 탭 ${n}개`, exact: true });

/** 새 탭 그룹을 만들고 이름을 정한다(만들면 바로 그 그룹을 보여 준다). */
async function addTabGroup(page: Page, name: string) {
  await page.getByRole("button", { name: "새 탭 그룹" }).click();
  const field = page.getByRole("textbox", { name: "탭 그룹 이름" });
  await expect(field).toBeFocused();
  await field.fill(name);
  await field.press("Enter");
  await expect(groupTab(page, name)).toHaveAttribute("aria-selected", "true");
}

/** from을 끌어 to 위(가운데, 또는 왼쪽 끝)에 놓는다. */
async function dragOnto(page: Page, from: Locator, to: Locator, where: "center" | "left" = "center") {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + 20, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 28, a.y + a.height / 2 + 6, { steps: 3 });
  await page.mouse.move(where === "left" ? b.x + 4 : b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
}

test("탭 그룹: 위쪽 막대에서 만들어 이름을 정하면 그룹마다 자기 탭만 보이고, 다른 그룹의 탭은 연결된 채로 남는다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.keyboard.type("echo first-group");
  await expect(terminal(page)).toContainText("first-group");
  // 그룹이 하나뿐이면 그룹 이름은 없고 '탭 그룹' 단추만 있다.
  await expect(page.locator(".tgroup")).toHaveCount(0);

  await addTabGroup(page, "운영");
  await expect(page.locator(".tgroup")).toHaveCount(2);
  await expect(tabsOf(page)).toHaveCount(0);
  await expect(page.getByText("'운영' 탭 그룹에 탭이 없습니다.")).toBeVisible();

  // 새 탭은 보고 있는 그룹에 열린다.
  await page.getByTitle(/^dev-box 연결/).click();
  await expect(tabsOf(page)).toHaveCount(1);
  await expect(tabsOf(page).first()).toContainText("dev-box");
  await expect(groupTab(page, "운영", 1)).toBeVisible();

  // 다른 그룹으로 가면 그 그룹의 탭만 보이고, 그 탭은 연결된 채 지난 화면 그대로다.
  await groupTab(page, "탭 그룹 1").click();
  await expect(tabsOf(page)).toHaveCount(1);
  await expect(tabsOf(page).first()).toContainText("localhost");
  await expect(tabsOf(page).first()).not.toHaveClass(/closed/);
  await expect(terminal(page)).toContainText("first-group");

  // 사이드바에서 다른 그룹에 열린 세션을 누르면 새로 열지 않고 그 그룹으로 간다.
  await page.getByTitle(/^dev-box 연결/).click();
  await expect(groupTab(page, "운영")).toHaveAttribute("aria-selected", "true");
  await expect(tabsOf(page)).toHaveCount(1);
  // 휠 클릭은 보고 있는 그룹에 새 탭을 연다.
  await page.getByTitle(/^localhost 연결/).click({ button: "middle" });
  await expect(groupTab(page, "운영", 2)).toBeVisible();
  await expect(groupTab(page, "탭 그룹 1", 1)).toBeVisible();

  // 연결된 탭이 있는 그룹을 닫으면 묻고, 그 그룹의 탭을 닫은 뒤 옆 그룹을 보여 준다.
  await groupChip(page, "운영").click({ button: "right" });
  await page.getByRole("menuitem", { name: "탭 그룹 닫기 · 탭 2개도 닫습니다" }).click();
  await page.locator("[role=alertdialog] .danger-fill").click();
  await expect(page.locator(".tgroup")).toHaveCount(0);
  await expect(tabsOf(page)).toHaveCount(1);
  await expect(terminal(page)).toContainText("first-group");
});

test("탭 그룹: 탭을 위쪽 막대의 그룹 이름이나 + 에 끌어다 놓거나 탭 메뉴로 다른 그룹에 옮긴다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await page.getByTitle(/^dev-box 연결/).click();
  await page.getByTitle(/^prod-web-01 연결/).click();
  await expect(tabsOf(page)).toHaveCount(3);

  // + 에 놓으면 그 탭으로 새 그룹을 만들고 이름을 정하게 한다. 보던 그룹은 그대로다.
  await dragOnto(page, tabsOf(page).filter({ hasText: "prod-web-01" }), page.getByRole("button", { name: "새 탭 그룹" }));
  const field = page.getByRole("textbox", { name: "탭 그룹 이름" });
  await expect(field).toBeFocused();
  await field.fill("운영");
  await field.press("Enter");
  await expect(groupTab(page, "탭 그룹 1", 2)).toHaveAttribute("aria-selected", "true");
  await expect(groupTab(page, "운영", 1)).toBeVisible();
  await expect(tabsOf(page)).toHaveCount(2);

  // 탭 메뉴로 옮긴다.
  await tabsOf(page).filter({ hasText: "dev-box" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "'운영' 탭 그룹으로 옮기기" }).click();
  await expect(groupTab(page, "운영", 2)).toBeVisible();
  await expect(tabsOf(page)).toHaveCount(1);

  // 그룹 이름 위에 놓는다. 보던 그룹이 비면 옮긴 탭을 따라 그 그룹을 보여 준다.
  await dragOnto(page, tabsOf(page).first(), groupChip(page, "운영"));
  await expect(groupTab(page, "운영", 3)).toHaveAttribute("aria-selected", "true");
  await expect(tabsOf(page)).toHaveCount(3);
  await expect(page.locator(".gtab.selected")).toContainText("localhost");
  await expect(terminal(page)).toContainText("localhost $");
  await expect(groupTab(page, "탭 그룹 1", 0)).toBeVisible();

  // 탭 메뉴로 새 그룹을 만든다. 보이는 탭이 바뀌어도 이름 칸은 그대로 입력을 받는다.
  await tabsOf(page).filter({ hasText: "dev-box" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "새 탭 그룹으로 옮기기" }).click();
  await expect(field).toBeFocused();
  await page.keyboard.type("작업");
  await page.keyboard.press("Enter");
  await expect(page.locator(".tgroup .t")).toHaveText(["탭 그룹 1", "운영", "작업"]);
  await expect(groupTab(page, "작업", 1)).toBeVisible();
  await expect(groupTab(page, "운영", 2)).toHaveAttribute("aria-selected", "true");
});

test("탭 그룹: 색과 이름을 바꾸고 끌어서 순서를 바꾸며, 잠갔다 열어도 남는다", async ({ page }) => {
  await createVault(page);
  await openLocal(page);
  await addTabGroup(page, "운영");
  await page.getByTitle(/^dev-box 연결/).click();
  await expect(tabsOf(page)).toHaveCount(1);

  // 색: 오른쪽 클릭 메뉴에서 고른다.
  await groupChip(page, "운영").click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.locator(".menu-title")).toHaveText("운영");
  await menu.getByRole("radio", { name: "빨강 (운영)" }).click();
  await expect(menu).toHaveCount(0);
  await expect(groupChip(page, "운영")).toHaveClass(/env-red/);

  // 이름: 더블클릭해서 고친다(누른 그룹을 보게 된다).
  await groupChip(page, "탭 그룹 1").dblclick();
  const field = page.getByRole("textbox", { name: "탭 그룹 이름" });
  await field.fill("작업");
  await field.press("Enter");
  await expect(groupTab(page, "작업", 1)).toHaveAttribute("aria-selected", "true");
  // Enter로 마치면 보던 터미널로 입력이 돌아간다.
  await expect(page.locator(".xterm-helper-textarea:focus")).toHaveCount(1);

  // 순서: 운영을 작업 앞으로 끈다. 끌어서 놓은 것은 그룹을 누른 것으로 치지 않는다.
  const names = () => page.locator(".tgroup .t").allTextContents();
  await expect.poll(names).toEqual(["작업", "운영"]);
  await dragOnto(page, groupChip(page, "운영"), groupChip(page, "작업"), "left");
  await expect.poll(names).toEqual(["운영", "작업"]);
  await expect(groupTab(page, "작업")).toHaveAttribute("aria-selected", "true");

  // 잠갔다 열면 이름·색·순서·보던 그룹과 탭이 남는다(연결은 끊긴 채로).
  await page.waitForTimeout(600);
  await lockAndUnlock(page);
  await expect.poll(names).toEqual(["운영", "작업"]);
  await expect(groupChip(page, "운영")).toHaveClass(/env-red/);
  await expect(groupTab(page, "작업", 1)).toHaveAttribute("aria-selected", "true");
  await expect(groupTab(page, "운영", 1)).toBeVisible();
  await expect(terminal(page)).toContainText("연결되지 않음");

  // 끊긴 탭뿐인 그룹은 묻지 않고 닫는다. 그룹이 하나 남으면 그룹 이름은 숨는다.
  await groupChip(page, "운영").click({ button: "right" });
  await page.getByRole("menuitem", { name: "탭 그룹 닫기 · 탭 1개도 닫습니다" }).click();
  await expect(page.locator(".tgroup")).toHaveCount(0);
  await expect(tabsOf(page)).toHaveCount(1);
  await expect(tabsOf(page).first()).toContainText("localhost");
});
