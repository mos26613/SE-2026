// The popup's Task Hub sign-in form and sign-out button (User Story 2.4.5, AB#590).
//
// The background worker does the work (auth.js): the popup sends it SIGN_IN, SIGN_OUT or
// GET_SIGN_IN_STATE, and never sees a token. The password is cleared from the form as soon as it is sent.
(function (root) {
  const CONNECTION_ERROR = "לא הצלחנו להתחבר. נסה/י שוב.";

  //   MSG, describeSendError   from messages.js
  //   dashboardUrl             the address the "forgot password" link shows
  //   openDashboard            opens a page of the dashboard that is running (popup.js)
  //   onChange                 called after a sign-in or sign-out, to redraw the rest of the popup
  // Returns { show }: draws the form, or who is signed in.
  function createSignIn({ document, chrome, MSG, describeSendError, dashboardUrl, openDashboard, onChange }) {
    const form = document.getElementById("signInForm");
    const email = document.getElementById("emailInput");
    const password = document.getElementById("passwordInput");
    const submit = document.getElementById("signInBtn");
    const errorText = document.getElementById("signInError");
    const account = document.getElementById("account");
    const accountEmail = document.getElementById("accountEmail");
    const signOutBtn = document.getElementById("signOutBtn");

    // Always resolves: a worker that can't be reached is an answer with an error.
    function ask(message) {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage(message, (answer) => {
          const failed = chrome.runtime.lastError;
          if (failed) resolve({ success: false, error: describeSendError(failed) });
          else resolve(answer || { success: false, error: CONNECTION_ERROR });
        });
      });
    }

    // `syncStatus`: after a failed refresh (AUTH_EXPIRED) the form is shown, whatever is saved.
    async function show(syncStatus) {
      const answer = await ask({ type: MSG.GET_SIGN_IN_STATE });
      const signedIn = Boolean(answer.success && answer.data && answer.data.signedIn) && syncStatus !== "AUTH_EXPIRED";
      form.hidden = signedIn;
      account.hidden = !signedIn;
      accountEmail.textContent = (signedIn && answer.data.email) || "";
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      const message = { type: MSG.SIGN_IN, email: email.value.trim(), password: password.value };
      password.value = "";
      errorText.textContent = "";
      if (!message.email || !message.password) {
        errorText.textContent = "יש למלא אימייל וסיסמה.";
        return;
      }
      submit.disabled = true;
      submit.textContent = "מתחבר/ת...";
      const answer = await ask(message);
      submit.disabled = false;
      submit.textContent = "התחבר/י";
      if (!answer.success) {
        errorText.textContent = answer.error || CONNECTION_ERROR;
        password.focus();
        return;
      }
      email.value = "";
      await onChange();
    });

    signOutBtn.addEventListener("click", async () => {
      signOutBtn.disabled = true;
      const answer = await ask({ type: MSG.SIGN_OUT });
      signOutBtn.disabled = false;
      errorText.textContent = "";
      await onChange(answer.success ? null : answer.error || CONNECTION_ERROR);
    });

    const forgotPassword = document.getElementById("forgotPasswordLink");
    forgotPassword.href = `${dashboardUrl}/forgot-password`;
    forgotPassword.addEventListener("click", (event) => {
      event.preventDefault();
      openDashboard("/forgot-password");
    });

    return { show };
  }

  root.TaskHubSignIn = { createSignIn };
})(globalThis);
