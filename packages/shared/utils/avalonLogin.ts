/**
 * AvalonAccess sign-in.
 *
 * The portal is mid-migration to Auth0 and serves one of two variants at random
 * from the same /UserProfile/LogOn URL:
 *   - legacy (`useAuth0Variant = false`): #old-login-form is shown — #UserName +
 *     #Password posted straight to /UserProfile/LogOn.
 *   - auth0  (`useAuth0Variant = true`):  #new-login-form is shown — #signin-email
 *     only, which redirects to Auth0's hosted login page.
 *
 * Both variants render the legacy form in the DOM; only its `display` differs,
 * and its POST endpoint still authenticates. So instead of guessing which
 * variant we got (or driving Auth0's hosted page), always unhide the legacy form
 * and submit that.
 *
 * The old selectors broke on 2026-08-25 when this rollout started: #UserName is
 * now type="email" (it used to be type="text"), and the only visible
 * type="text" input on the Auth0 variant is the hidden confirmation-code field.
 */

const LEGACY_FORM = "#old-login-form";
const AUTH0_FORM = "#new-login-form";

export const EMAIL_FIELD = "#UserName";
export const PASSWORD_FIELD = "#Password";
export const SUBMIT_BUTTON = "#old-login-form button[type='submit']";

/**
 * Waits for the sign-in page, reveals the legacy form if the Auth0 variant was
 * served, and fills in the credentials. Returns the selector of the submit
 * button so the caller can decide how to wait for the navigation it triggers.
 */
export async function fillLoginForm(
  page: any,
  email: string,
  password: string,
  timeout: number = 10000
): Promise<string> {
  // Attached, not visible: on the Auth0 variant these fields exist but are
  // inside a display:none container.
  await page.waitForSelector(`${EMAIL_FIELD}, ${PASSWORD_FIELD}`, {
    timeout,
    visible: false,
  });

  const revealed = await page.evaluate(
    (selectors: { legacy: string; auth0: string }) => {
      const legacy = document.querySelector(selectors.legacy) as HTMLElement | null;
      const auth0 = document.querySelector(selectors.auth0) as HTMLElement | null;
      if (!legacy) return false;
      legacy.style.display = "block";
      if (auth0) auth0.style.display = "none";
      return true;
    },
    { legacy: LEGACY_FORM, auth0: AUTH0_FORM }
  );

  if (!revealed) {
    throw new Error(
      "Legacy login form (#old-login-form) not found - AvalonAccess may have " +
        "completed its Auth0 migration; the Auth0 hosted login flow now has to " +
        "be implemented."
    );
  }

  await page.waitForSelector(EMAIL_FIELD, { timeout });

  await page.type(EMAIL_FIELD, email);
  await page.type(PASSWORD_FIELD, password);

  return SUBMIT_BUTTON;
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
