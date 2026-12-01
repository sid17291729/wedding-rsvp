// Wedding RSVP form — Google sign-in, one editable RSVP per email.

const SIDE = document.body.dataset.side;

const signinGate = document.getElementById("signin-gate");
const signinError = document.getElementById("signin-error");
const formIntro = document.getElementById("form-intro");
const formHeading = document.getElementById("form-heading");
const formSubtitle = document.getElementById("form-subtitle");
const signedInAs = document.getElementById("signed-in-as");

const form = document.getElementById("rsvp-form");
const nameInput = document.getElementById("name");
const emailInput = document.getElementById("email");
const phoneInput = document.getElementById("phone");
const guestsField = document.getElementById("guests-field");
const guestsInput = document.getElementById("guests");
const messageInput = document.getElementById("message");

const thankYou = document.getElementById("thank-you");
const thankYouText = document.getElementById("thank-you-text");
const formError = document.getElementById("form-error");
const submitBtn = document.getElementById("submit-btn");
const card = form.closest(".card");

let loadingOverlay = null;
let loadingTitle = null;

function ensureLoadingOverlay() {
  if (loadingOverlay || !card) return;
  loadingOverlay = document.createElement("div");
  loadingOverlay.className = "rsvp-loading-overlay hidden";
  loadingOverlay.setAttribute("role", "status");
  loadingOverlay.setAttribute("aria-live", "polite");
  loadingOverlay.innerHTML =
    '<div class="rsvp-loading-box">' +
      '<div class="rsvp-spinner" aria-hidden="true"></div>' +
      '<p class="rsvp-loading-title"></p>' +
      '<p class="rsvp-loading-sub">Please wait a moment while we confirm your response.</p>' +
    '</div>';
  loadingTitle = loadingOverlay.querySelector(".rsvp-loading-title");
  card.appendChild(loadingOverlay);
}

function setSubmittingState(active, editing) {
  ensureLoadingOverlay();
  if (active) {
    form.setAttribute("aria-busy", "true");
    submitBtn.disabled = true;
    submitBtn.classList.add("is-loading");
    submitBtn.textContent = editing ? "Updating…" : "Sending…";
    if (loadingOverlay) {
      loadingTitle.textContent = editing ? "Updating your RSVP…" : "Saving your RSVP…";
      loadingOverlay.classList.remove("hidden");
    }
  } else {
    form.removeAttribute("aria-busy");
    submitBtn.classList.remove("is-loading");
    if (loadingOverlay) {
      loadingOverlay.classList.add("hidden");
    }
  }
}

const EVENT_KEYS = ["haldi", "cocktail", "wedding", "reception"];
const eventCheckboxes = Array.from(form.querySelectorAll("input[data-event]"));
const hasPerEventRsvp = eventCheckboxes.length > 0;
const acceptAllBtn = document.getElementById("accept-all-btn");
const declineAllBtn = document.getElementById("decline-all-btn");

let idToken = null;
let isEditing = false;
let declinedExplicitly = false;
const isLocalPreview =
  (location.hostname === "localhost" || location.hostname === "127.0.0.1") &&
  new URLSearchParams(location.search).has("preview");

function syncPerEventUI() {
  if (!hasPerEventRsvp) return;
  let checkedCount = 0;
  eventCheckboxes.forEach((cb) => {
    const item = cb.closest(".event-rsvp-item");
    if (item) item.classList.toggle("is-checked", cb.checked);
    if (cb.checked) checkedCount++;
  });

  const allChecked = checkedCount === eventCheckboxes.length;
  const isDeclined = declinedExplicitly && checkedCount === 0;

  if (acceptAllBtn) {
    acceptAllBtn.classList.toggle("is-active", allChecked);
    acceptAllBtn.setAttribute("aria-pressed", String(allChecked));
  }
  if (declineAllBtn) {
    declineAllBtn.classList.toggle("is-active", isDeclined);
    declineAllBtn.setAttribute("aria-pressed", String(isDeclined));
  }
  guestsField.classList.toggle("hidden", isDeclined);
}

if (hasPerEventRsvp) {
  if (acceptAllBtn) {
    acceptAllBtn.addEventListener("click", () => {
      declinedExplicitly = false;
      eventCheckboxes.forEach((cb) => {
        cb.checked = true;
      });
      formError.classList.add("hidden");
      syncPerEventUI();
    });
  }

  if (declineAllBtn) {
    declineAllBtn.addEventListener("click", () => {
      declinedExplicitly = true;
      eventCheckboxes.forEach((cb) => {
        cb.checked = false;
      });
      formError.classList.add("hidden");
      syncPerEventUI();
    });
  }

  eventCheckboxes.forEach((cb) => {
    cb.addEventListener("change", () => {
      if (cb.checked) declinedExplicitly = false;
      formError.classList.add("hidden");
      syncPerEventUI();
    });
  });
} else {
  // Guest count is irrelevant when declining — hide it then
  form.querySelectorAll("input[name='attending']").forEach((radio) => {
    radio.addEventListener("change", () => {
      const declining = form.attending.value === "No";
      guestsField.classList.toggle("hidden", declining);
    });
  });
}

// --- Google sign-in -------------------------------------------------------

function initGoogleSignIn() {
  if (!GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.startsWith("PASTE_")) {
    return showSigninError(
      "Sign-in isn't configured yet (missing Google Client ID in assets/config.js)."
    );
  }
  if (typeof google === "undefined" || !google.accounts || !google.accounts.id) {
    return showSigninError(
      "Google sign-in couldn't load. Please check your connection and refresh."
    );
  }
  google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    callback: handleCredentialResponse
  });
  google.accounts.id.renderButton(document.getElementById("google-btn"), {
    theme: "filled_black",
    size: "large",
    shape: "pill",
    text: "signin_with",
    width: 260
  });
}

// Exposed on window so it can also serve as a GIS HTML callback / be testable.
window.handleCredentialResponse = handleCredentialResponse;

async function handleCredentialResponse(response) {
  idToken = response.credential;
  const claims = decodeJwt(idToken); // display only — the server re-verifies

  signinGate.classList.add("hidden");
  formIntro.classList.remove("hidden");
  form.classList.remove("hidden");

  if (claims) {
    if (claims.name) nameInput.value = claims.name;
    if (claims.email) emailInput.value = claims.email;
    signedInAs.textContent = claims.email ? "Signed in as " + claims.email : "";
  }

  // Look up an existing RSVP so the guest can edit it
  if (SCRIPT_URL && !SCRIPT_URL.startsWith("PASTE_")) {
    try {
      const body = new URLSearchParams();
      body.set("action", "lookup");
      body.set("credential", idToken);
      const res = await fetch(SCRIPT_URL, { method: "POST", body });
      const out = await res.json();
      if (out.result === "success" && out.found && out.entry) {
        prefillFromEntry(out.entry);
      }
    } catch (err) {
      // Non-fatal: they can still submit a fresh RSVP.
    }
  }
}

function prefillFromEntry(entry) {
  isEditing = true;
  if (entry.name) nameInput.value = entry.name;
  if (entry.phone) phoneInput.value = entry.phone;

  if (hasPerEventRsvp) {
    const hasSavedEventChoice = EVENT_KEYS.some((key) => entry[key] === "Yes");
    if (entry.attending === "No") {
      declinedExplicitly = true;
      eventCheckboxes.forEach((cb) => {
        cb.checked = false;
      });
    } else if (hasSavedEventChoice) {
      declinedExplicitly = false;
      eventCheckboxes.forEach((cb) => {
        cb.checked = entry[cb.dataset.event] === "Yes";
      });
    } else if (entry.attending === "Yes") {
      // Legacy RSVP from before per-event selection existed: select all events on this link
      declinedExplicitly = false;
      eventCheckboxes.forEach((cb) => {
        cb.checked = true;
      });
    }
    syncPerEventUI();
  } else {
    if (entry.attending === "Yes") document.getElementById("attend-yes").checked = true;
    if (entry.attending === "No") document.getElementById("attend-no").checked = true;
    guestsField.classList.toggle("hidden", entry.attending === "No");
  }

  if (entry.guests) guestsInput.value = entry.guests;
  if (entry.message) messageInput.value = entry.message;

  formHeading.textContent = "Edit your RSVP";
  formSubtitle.textContent =
    "You've responded before — update anything you like and save again.";
  submitBtn.textContent = "Update RSVP";
}

function decodeJwt(token) {
  try {
    let part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = part.length % 4 ? "====".slice(part.length % 4) : "";
    const json = decodeURIComponent(
      atob(part + pad)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    return JSON.parse(json);
  } catch (e) {
    return null;
  }
}

function showSigninError(msg) {
  signinError.textContent = msg;
  signinError.classList.remove("hidden");
}

function showFormError(msg) {
  formError.textContent = msg;
  formError.classList.remove("hidden");
}

// --- Submit (create or update) --------------------------------------------

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  formError.classList.add("hidden");

  if (!idToken) {
    return showFormError("Please sign in with Google first.");
  }
  if (SCRIPT_URL.startsWith("PASTE_")) {
    return showFormError(
      "The form is not connected yet — the Apps Script URL is missing in assets/config.js."
    );
  }

  let attending = "";
  let selectedLabels = [];
  const body = new URLSearchParams();

  if (hasPerEventRsvp) {
    const selected = eventCheckboxes.filter((cb) => cb.checked);
    if (selected.length === 0 && !declinedExplicitly) {
      return showFormError(
        "Please select the events you'll attend, or choose Regretfully Decline."
      );
    }
    attending = selected.length > 0 ? "Yes" : "No";
    selectedLabels = selected.map((cb) => cb.dataset.label || cb.dataset.event);
    body.set("per_event", "1");
    EVENT_KEYS.forEach((key) => {
      const cb = eventCheckboxes.find((c) => c.dataset.event === key);
      body.set(key, cb && cb.checked ? "Yes" : "");
    });
  } else {
    attending = form.attending.value;
  }

  const label = submitBtn.textContent;
  setSubmittingState(true, isEditing);

  body.set("action", "submit");
  body.set("credential", idToken);
  body.set("side", SIDE);
  body.set("name", nameInput.value);
  body.set("phone", phoneInput.value);
  body.set("attending", attending);
  body.set("guests", attending === "Yes" ? guestsInput.value : "0");
  body.set("message", messageInput.value);

  try {
    if (isLocalPreview) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    } else {
      const res = await fetch(SCRIPT_URL, { method: "POST", body });
      const out = await res.json();
      if (out.result !== "success") throw new Error(out.error || "error");
    }

    if (attending === "Yes") {
      thankYouText.textContent = selectedLabels.length
        ? "We can't wait to celebrate with you! Confirmed for: " + selectedLabels.join(", ") + "."
        : "We can't wait to celebrate with you!";
    } else {
      thankYouText.textContent =
        "We're sorry you can't make it — thank you for letting us know.";
    }
    setSubmittingState(false);
    form.classList.add("hidden");
    formIntro.classList.add("hidden");
    thankYou.classList.remove("hidden");
    if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (err) {
    setSubmittingState(false);
    const code = String(err.message);
    showFormError(
      code === "auth"
        ? "Your sign-in expired — please refresh the page and sign in again."
        : code === "busy"
          ? "Lots of guests are responding right now — please wait a few seconds and try again."
          : "Something went wrong saving your RSVP. Please try again, or contact us directly."
    );
    submitBtn.disabled = false;
    submitBtn.textContent = label;
  }
});

// --- Floating event cards scroll reveal -----------------------------------

function initEventCardsReveal() {
  const cards = document.querySelectorAll(".event-card");
  if (!cards.length) return;

  const prefersReducedMotion =
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (prefersReducedMotion || !("IntersectionObserver" in window)) {
    cards.forEach((card) => card.classList.add("is-visible"));
    return;
  }

  cards.forEach((card) => card.classList.add("will-reveal"));

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    },
    {
      threshold: 0.15,
      rootMargin: "0px 0px -30px 0px"
    }
  );

  cards.forEach((card) => observer.observe(card));
}

initEventCardsReveal();
if (isLocalPreview) {
  idToken = "local-preview";
  signinGate.classList.add("hidden");
  formIntro.classList.remove("hidden");
  form.classList.remove("hidden");
  nameInput.value = "Priya Verma";
  emailInput.value = "priya.preview@example.com";
  signedInAs.textContent = "Local preview mode (no data will be saved)";
} else {
  initGoogleSignIn();
}
