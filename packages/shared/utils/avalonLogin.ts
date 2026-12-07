/**
 * AvalonAccess sign-in.
 *
 * AvalonAccess has finished its Auth0 migration: the legacy #UserName/#Password
 * form is still in the DOM but no longer authenticates. Sign-in is now two steps:
 *   1. avalonaccess.com/UserProfile/LogOn: enter the email in #signin-email and
 *      click #auth0-sign-in, which redirects to Auth0's hosted login page.
 *   2. auth.avaloncommunities.com/u/login: the email is prefilled in #username;
 *      enter #password and submit. Auth0 then redirects back to AvalonAccess
 *      (honouring the original ReturnUrl).
 *
 * The Auth0 page includes a Cloudflare Turnstile "Verify you are human"
 * checkbox. Clicking it passes in headed Chrome but always fails in headless
 * Chrome, so the browser must run headed (HEADLESS_MODE=false, under xvfb on CI).
 */

export const AUTH0_HOST = "auth.avaloncommunities.com";

const AVALON_EMAIL_FIELD = "#signin-email";
const AVALON_CONTINUE_BUTTON = "#auth0-sign-in";
const AVALON_EMAIL_ERROR = "#signin-email-error";
const AVALON_CONFIRM_MODAL = "#confirm-account-modal";

const AUTH0_EMAIL_FIELD = "input#username";
const AUTH0_PASSWORD_FIELD = "input#password";
// Auth0 also renders an aria-hidden duplicate submit button behind the inputs.
const AUTH0_SUBMIT_BUTTON =
  "button[type='submit'][name='action']:not([aria-hidden='true'])";
const AUTH0_CAPTCHA = ".ulp-captcha-container";
const AUTH0_CAPTCHA_TOKEN = ".ulp-captcha-container input[name='captcha']";
const AUTH0_ERROR =
  "[id^='error-element-'], .ulp-input-error-message, .ulp-alert, #prompt-alert";

const isAuth0 = (url: string | URL) => new URL(String(url)).hostname === AUTH0_HOST;

/**
 * Signs in from the AvalonAccess LogOn page (or an already-open Auth0 page) and
 * resolves once Auth0 has redirected back to AvalonAccess. Throws with Auth0's
 * error text when the credentials are rejected.
 */
export async function loginToAvalon(
  page: any,
  email: string,
  password: string,
  timeout: number = 15000
): Promise<void> {
  // Raw Playwright page: the Puppeteer-compatible wrapper has no waitForURL.
  const pw = page._playwrightPage ?? page;
  // Redirects through Auth0 can be slow, especially on CI runners.
  const navigationTimeout = Math.max(timeout * 3, 30000);

  if (!isAuth0(pw.url())) {
    await pw.waitForSelector(AVALON_EMAIL_FIELD, { state: "visible", timeout });
    await pw.fill(AVALON_EMAIL_FIELD, email);

    // #auth0-sign-in first POSTs the email to /UserProfile/CheckAccountStatus
    // and only redirects to Auth0 for a confirmed account; otherwise it shows
    // #signin-email-error or the confirm-account modal.
    const redirected = pw
      .waitForURL(isAuth0, { timeout: navigationTimeout, waitUntil: "domcontentloaded" })
      .then(() => null);
    const rejected = pw
      .locator(AVALON_EMAIL_ERROR)
      .filter({ hasText: /\S/ })
      .waitFor({ state: "visible", timeout: navigationTimeout })
      .then(async () => (await pw.innerText(AVALON_EMAIL_ERROR)).trim());
    const unconfirmed = pw
      .waitForSelector(AVALON_CONFIRM_MODAL, { state: "visible", timeout: navigationTimeout })
      .then(() => "account is not confirmed - confirm it once in a browser");
    [redirected, rejected, unconfirmed].forEach((p) => p.catch(() => {}));

    await pw.click(AVALON_CONTINUE_BUTTON);
    const error = await Promise.race([redirected, rejected, unconfirmed]);
    if (error) throw new Error(`Login failed: ${error}`);
  }

  await pw.waitForSelector(AUTH0_EMAIL_FIELD, { state: "visible", timeout });
  if ((await pw.inputValue(AUTH0_EMAIL_FIELD)) !== email) {
    await pw.fill(AUTH0_EMAIL_FIELD, email);
  }

  // Auth0 can switch to identifier-first (email, Continue, then password).
  if (!(await pw.isVisible(AUTH0_PASSWORD_FIELD))) {
    await pw.click(AUTH0_SUBMIT_BUTTON);
  }
  await pw.waitForSelector(AUTH0_PASSWORD_FIELD, { state: "visible", timeout });
  await pw.fill(AUTH0_PASSWORD_FIELD, password);
  await passCaptcha(pw, timeout);

  const redirected = pw
    .waitForURL((url: URL) => !isAuth0(url), {
      timeout: navigationTimeout,
      waitUntil: "domcontentloaded",
    })
    .then(() => "ok" as const);
  const errorMessage = pw.locator(AUTH0_ERROR).filter({ hasText: /\S/ }).first();
  const rejected = errorMessage
    .waitFor({ state: "visible", timeout: navigationTimeout })
    .then(() => "error" as const);
  // The losers of the race reject on timeout later; don't let that go unhandled.
  [redirected, rejected].forEach((p) => p.catch(() => {}));

  await pw.click(AUTH0_SUBMIT_BUTTON);
  const outcome = await Promise.race([redirected, rejected]);

  if (outcome === "error") {
    const message = (await errorMessage.innerText()).trim();
    throw new Error(`Login failed: ${message || "Auth0 rejected the credentials"}`);
  }
}

/**
 * Clicks the Turnstile checkbox (if shown) and waits for Auth0 to receive its
 * token. Turnstile sometimes passes on its own, so give it a moment first.
 */
async function passCaptcha(pw: any, timeout: number): Promise<void> {
  if (!(await pw.isVisible(AUTH0_CAPTCHA))) return;

  const tokenReady = (ms: number) =>
    pw
      .waitForFunction(
        (sel: string) => !!(document.querySelector(sel) as HTMLInputElement | null)?.value,
        AUTH0_CAPTCHA_TOKEN,
        { timeout: ms }
      )
      .then(() => true, () => false);

  if (await tokenReady(3000)) return;

  // The checkbox lives in a cross-origin iframe inside a closed shadow root, so
  // it can't be selected; find the frame and click where the checkbox sits.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const box = await turnstileBox(pw, timeout);
    if (box) await pw.mouse.click(box.x + 30, box.y + box.height / 2);
    if (await tokenReady(8000)) return;
  }

  throw new Error(
    "Login failed: Auth0's 'Verify you are human' check did not pass. " +
      "It fails in headless Chrome - run headed (HEADLESS_MODE=false, under xvfb on CI)."
  );
}

async function turnstileBox(pw: any, timeout: number) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const frame = pw
      .frames()
      .find((f: any) => f.url().includes("challenges.cloudflare.com"));
    const box = frame && (await (await frame.frameElement()).boundingBox());
    if (box && box.width > 0) return box;
    await pw.waitForTimeout(500);
  }
  return pw.locator(AUTH0_CAPTCHA).first().boundingBox();
}

/**
 * Dumps a screenshot and the page HTML next to the workspace root so the
 * workflow's `ci-error-*` artifact step has something to upload. No-ops outside
 * CI and never throws - it only runs while another failure is being handled.
 */
export async function captureFailureArtifacts(page: any, label: string): Promise<void> {
  if (!process.env.GITHUB_ACTIONS || !page) return;

  try {
    const fs = require("fs");
    await page.screenshot({ path: `ci-error-${label}.png`, fullPage: true });
    fs.writeFileSync(`ci-error-${label}.html`, await page.content());
    console.log(`📸 Saved ci-error-${label}.png / .html for debugging`);
  } catch (error: any) {
    console.log(`⚠️  Could not capture failure artifacts: ${error.message}`);
  }
}
