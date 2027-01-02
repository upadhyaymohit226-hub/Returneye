import { createAuthClient } from "@neon/neon-js/auth";

const CONFIG = {
  authUrl: "https://ep-sweet-flower-brh4c4h7.neonauth.c-6.ap-southeast-1.aws.neon.tech/neondb/auth",
  apiBaseUrl: "https://ep-sweet-flower-brh4c4h7.apirest.c-6.ap-southeast-1.aws.neon.tech/neondb/rest/v1"
};
const authClient = createAuthClient(CONFIG.authUrl);

const $ = (selector) => document.querySelector(selector);
const toast = $("#toast");
const cameraButton = $("#camera-toggle");
const cameraPreview = $("#camera-preview");
const cameraStatus = $("#camera-status");
const detailsForm = $("#details-form");
const manualTrackingForm = $("#manual-tracking-form");
const manualTrackingInput = $("#manual-tracking-number");
const conditionSelect = $("#condition");
const issueSelect = $("#issue");
let pendingReturn = null;
let scanLocked = false;
let toastTimer;
let detecting = false;
let zxingControls = null;
let cameraAttempt = 0;
let authMode = "sign_in";
let searchedTrackingNumber = null;

function notify(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3500);
}

async function request(path, options = {}) {
  if (!CONFIG.apiBaseUrl) {
    throw new Error("Set apiBaseUrl in app.js to connect the Neon Data API.");
  }
  const { data, error } = await authClient.getSession();
  if (error) throw new Error(error.message || "Could not retrieve the Neon session.");
  const token = data?.session?.token;
  if (!token) {
    throw new Error("No Neon JWT is available. Sign in to Neon Auth, then try again.");
  }
  const response = await fetch(`${CONFIG.apiBaseUrl.replace(/\/$/, "")}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...options.headers
    }
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(detail || `Request failed (${response.status})`);
  }
  if (response.status === 204) return null;
  return response.json();
}

function showError(error) {
  notify(error instanceof Error ? error.message : "Something went wrong. Please try again.");
}

function setAuthMode(mode) {
  authMode = mode;
  const signingUp = mode === "sign_up";
  $("#auth-heading").textContent = signingUp ? "Create your account" : "Sign in";
  $("#auth-submit").textContent = signingUp ? "Create account" : "Sign in";
  $("#auth-mode-toggle").textContent = signingUp ? "Back to sign in" : "Create an account";
  $("#name-field").hidden = !signingUp;
  $("#auth-name").required = signingUp;
  $("#auth-password").autocomplete = signingUp ? "new-password" : "current-password";
}

async function updateAuthState() {
  const { data, error } = await authClient.getSession();
  if (error) throw new Error(error.message || "Could not retrieve the Neon session.");
  const session = data?.session;
  const authenticated = Boolean(session?.token);
  $("#auth-panel").hidden = authenticated;
  $("#app-content").hidden = !authenticated;
  $("#app-nav").hidden = !authenticated;
  $("#account-controls").hidden = !authenticated;
  if (authenticated) {
    $("#account-email").textContent = data.user?.email || session.user?.email || "Signed-in";
    loadRecent();
  }
  return authenticated;
}

$("#auth-mode-toggle").addEventListener("click", () => {
  setAuthMode(authMode === "sign_in" ? "sign_up" : "sign_in");
});

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const email = $("#auth-email").value.trim();
  const password = $("#auth-password").value;
  const submitButton = $("#auth-submit");
  submitButton.disabled = true;
  try {
    const result = authMode === "sign_up"
      ? await authClient.signUp.email({ name: $("#auth-name").value.trim(), email, password })
      : await authClient.signIn.email({ email, password });
    if (result?.error) throw new Error(result.error.message || "Authentication failed.");
    const authenticated = await updateAuthState();
    if (authenticated) {
      notify(authMode === "sign_up" ? "Account created and signed in." : "Signed in.");
    } else if (authMode === "sign_up") {
      setAuthMode("sign_in");
      $("#auth-message").textContent = "Account created. Sign in to continue; check your email if verification is required.";
      notify("Account created. Sign in to continue.");
    } else {
      throw new Error("Sign-in completed but no session was returned.");
    }
  } catch (error) {
    showError(error);
  } finally {
    submitButton.disabled = false;
  }
});

$("#sign-out").addEventListener("click", async () => {
  try {
    discardPendingReturn();
    const result = await authClient.signOut();
    if (result?.error) throw new Error(result.error.message || "Could not sign out.");
    await updateAuthState();
    notify("Signed out.");
  } catch (error) {
    showError(error);
  }
});

function tableMarkup(rows) {
  if (!rows.length) return '<p class="empty">No returns found.</p>';
  const table = document.createElement("table");
  table.innerHTML = "<thead><tr><th>Tracking number</th><th>Condition</th><th>Issue</th><th>Claim raised</th><th>Scan time</th></tr></thead>";
  const body = document.createElement("tbody");
  const issueLabels = {
    wrong_item: "Wrong item",
    quality_issue: "Quality issue",
    logistics_damage: "Logistics damage",
    no_issue: "No issue"
  };
  rows.forEach((row) => {
    const tr = document.createElement("tr");
    [row.tracking_number, row.condition || "—", issueLabels[row.issue] || row.issue || "—"].forEach((value) => {
      const td = document.createElement("td");
      td.textContent = value;
      tr.append(td);
    });
    const claimCell = document.createElement("td");
    const claimButton = document.createElement("button");
    claimButton.type = "button";
    claimButton.textContent = row.claim_raised ? "Yes" : "No";
    claimButton.setAttribute("aria-label", `Claim raised: ${claimButton.textContent}`);
    claimButton.addEventListener("click", () => toggleClaim(row, claimButton));
    claimCell.append(claimButton);
    tr.append(claimCell);
    const timeCell = document.createElement("td");
    const date = new Date(row.created_at);
    timeCell.textContent = Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
    tr.append(timeCell);
    body.append(tr);
  });
  table.append(body);
  return table;
}

function renderRows(container, rows) {
  container.replaceChildren(tableMarkup(rows));
}

function stopCamera(message = "") {
  cameraAttempt++;
  detecting = false;
  if (zxingControls) zxingControls.stop();
  zxingControls = null;
  const stream = cameraPreview.srcObject;
  if (stream) stream.getTracks().forEach((track) => track.stop());
  cameraPreview.srcObject = null;
  cameraPreview.hidden = true;
  cameraButton.disabled = Boolean(pendingReturn);
  cameraButton.textContent = "Start camera scan";
  cameraStatus.textContent = message;
}

async function loadBarcodeReader() {
  try {
    const [browser, library] = await Promise.all([
      import("@zxing/browser"),
      import("@zxing/library")
    ]);
    return { ...browser, DecodeHintType: library.DecodeHintType };
  } catch {
    try {
      const [browser, library] = await Promise.all([
        import("https://esm.sh/@zxing/browser@0.1.5?bundle&target=es2020"),
        import("https://esm.sh/@zxing/library@0.21.0?bundle&target=es2020")
      ]);
      return { ...browser, DecodeHintType: library.DecodeHintType };
    } catch {
      throw new Error("Could not load the barcode scanner. Check your internet connection or content blocker, then reload Returneye.");
    }
  }
}

async function startCamera() {
  if (detecting) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    notify("Camera access requires HTTPS (or localhost) and browser camera permission.");
    return;
  }
  const attempt = ++cameraAttempt;
  detecting = true;
  cameraButton.disabled = true;
  cameraButton.textContent = "Opening camera…";
  cameraStatus.textContent = "Starting camera…";
  try {
    const { BrowserMultiFormatReader, BarcodeFormat, DecodeHintType } = await loadBarcodeReader();
    if (!detecting || attempt !== cameraAttempt) return;
    const hints = new Map([
      [DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.CODE_128,
        BarcodeFormat.CODE_39,
        BarcodeFormat.CODE_93,
        BarcodeFormat.ITF,
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.PDF_417,
        BarcodeFormat.RSS_14,
        BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E,
        BarcodeFormat.QR_CODE,
        BarcodeFormat.AZTEC,
        BarcodeFormat.CODABAR,
        BarcodeFormat.MAXICODE,
        BarcodeFormat.UPC_EAN_EXTENSION,
        BarcodeFormat.DATA_MATRIX
      ]],
    ]);
    const reader = new BrowserMultiFormatReader(hints, {
      delayBetweenScanAttempts: 250,
      delayBetweenScanSuccess: 250
    });
    cameraPreview.hidden = false;
    zxingControls = await reader.decodeFromConstraints({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      }
    }, cameraPreview, (result, error, controls) => {
      if (!result || !detecting) return;
      zxingControls = controls;
      stopCamera("Barcode detected.");
      handleScan(result.getText());
    });
    if (!detecting || attempt !== cameraAttempt) {
      zxingControls?.stop();
      return;
    }
    cameraButton.disabled = false;
    cameraButton.textContent = "Stop camera";
    cameraStatus.textContent = "Center the barcode, hold steady, and move closer until it looks sharp.";
  } catch (error) {
    if (attempt === cameraAttempt) {
      stopCamera();
      showError(error);
    } else {
      cameraButton.disabled = false;
    }
  }
}

cameraButton.addEventListener("click", () => {
  if (detecting) stopCamera("Camera stopped.");
  else startCamera();
});

async function toggleClaim(row, button) {
  button.disabled = true;
  try {
    await request(`/returns?id=eq.${encodeURIComponent(row.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ claim_raised: !row.claim_raised })
    });
    row.claim_raised = !row.claim_raised;
    button.textContent = row.claim_raised ? "Yes" : "No";
    button.setAttribute("aria-label", `Claim raised: ${button.textContent}`);
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
  }
}

function buildListQuery({ trackingNumber, limit } = {}) {
  const params = new URLSearchParams({
    select: "id,tracking_number,condition,issue,claim_raised,created_at"
  });
  const duration = $("#duration-filter").value;
  if (duration !== "all") {
    const from = new Date(Date.now() - Number(duration) * 24 * 60 * 60 * 1000).toISOString();
    params.set("created_at", `gte.${from}`);
  }
  const condition = $("#condition-filter").value;
  if (condition !== "all") params.set("condition", `eq.${condition}`);
  if (trackingNumber) params.set("tracking_number", `eq.${trackingNumber}`);
  const sort = $("#sort-order").value;
  const order = limit || sort === "date-desc" ? "created_at.desc" : "created_at.asc";
  params.set("order", order);
  if (limit) params.set("limit", String(limit));
  return `/returns?${params}`;
}

function sortRows(rows) {
  const sort = $("#sort-order").value;
  if (sort === "date-asc") return rows.slice().reverse();
  return rows;
}

async function loadRecent() {
  const container = $("#recent-results");
  container.textContent = "Loading…";
  try {
    const rows = await request(buildListQuery({ limit: 20 }));
    renderRows(container, sortRows(rows));
  } catch (error) {
    container.textContent = "Could not load recent returns.";
    showError(error);
  }
}

async function loadSearchResults(trackingNumber) {
  const container = $("#search-results");
  container.textContent = "Searching…";
  try {
    const rows = await request(buildListQuery({ trackingNumber }));
    renderRows(container, rows);
  } catch (error) {
    container.textContent = "Search failed.";
    showError(error);
  }
}

async function refreshReturnLists() {
  const tasks = [loadRecent()];
  if (searchedTrackingNumber) tasks.push(loadSearchResults(searchedTrackingNumber));
  await Promise.all(tasks);
}

$("#duration-filter").addEventListener("change", refreshReturnLists);
$("#condition-filter").addEventListener("change", refreshReturnLists);
$("#sort-order").addEventListener("change", refreshReturnLists);

$("#scan-tab").addEventListener("click", () => {
  $("#scan-view").hidden = false;
  $("#home-view").hidden = true;
  $("#scan-tab").setAttribute("aria-pressed", "true");
  $("#home-tab").setAttribute("aria-pressed", "false");
});

$("#home-tab").addEventListener("click", () => {
  stopCamera();
  $("#scan-view").hidden = true;
  $("#home-view").hidden = false;
  $("#scan-tab").setAttribute("aria-pressed", "false");
  $("#home-tab").setAttribute("aria-pressed", "true");
  $("#search-input").focus();
  loadRecent();
});

async function handleScan(rawTrackingNumber, source = "barcode") {
  const trackingNumber = rawTrackingNumber.trim();
  if (!trackingNumber) return;
  if (scanLocked) {
    notify("Finish the current return before scanning another.");
    return;
  }
  scanLocked = true;
  try {
    const search = new URLSearchParams({
      select: "id",
      tracking_number: `eq.${trackingNumber}`,
      limit: "1"
    });
    const existing = await request(`/returns?${search}`);
    if (existing.length) {
      scanLocked = false;
      setScanFeedback(`Already received: ${trackingNumber}`, "duplicate");
      return;
    }
    pendingReturn = { tracking_number: trackingNumber };
    cameraButton.disabled = true;
    manualTrackingForm.hidden = true;
    cameraStatus.textContent = source === "manual"
      ? "Tracking number entered. Complete the return details."
      : "Barcode found. Complete the return details.";
    setScanFeedback(
      `${source === "manual" ? "Tracking number entered" : "Barcode scanned"}: ${trackingNumber}. Add condition and issue to finish.`,
      "info"
    );
    detailsForm.reset();
    detailsForm.hidden = false;
  } catch (error) {
    scanLocked = false;
    showError(error);
  }
}

function setScanFeedback(message, state) {
  const feedback = $("#scan-feedback");
  feedback.textContent = message;
  feedback.className = `scan-feedback ${state}`;
  feedback.hidden = false;
}

function discardPendingReturn(showMessage = false) {
  stopCamera();
  pendingReturn = null;
  scanLocked = false;
  detailsForm.reset();
  detailsForm.hidden = true;
  manualTrackingForm.reset();
  manualTrackingForm.hidden = false;
  cameraButton.disabled = false;
  cameraStatus.textContent = "";
  if (showMessage) setScanFeedback("Return canceled. Nothing was saved.", "info");
}

manualTrackingForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const trackingNumber = manualTrackingInput.value.trim();
  if (!trackingNumber) {
    manualTrackingInput.setCustomValidity("Enter a tracking number.");
    manualTrackingInput.reportValidity();
    return;
  }
  manualTrackingInput.setCustomValidity("");
  handleScan(trackingNumber, "manual");
});

detailsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingReturn || !detailsForm.reportValidity()) return;
  const saved = pendingReturn;
  const submitButton = detailsForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    const rows = await request("/returns", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        tracking_number: saved.tracking_number,
        condition: conditionSelect.value,
        issue: issueSelect.value,
        claim_raised: false
      })
    });
    if (!rows.length || rows[0].id == null) {
      throw new Error("Return was not saved. Check Data API permissions and try again.");
    }
    notify(`Saved: ${saved.tracking_number}`);
    setScanFeedback(`Done — package received: ${saved.tracking_number}`, "success");
    pendingReturn = null;
    scanLocked = false;
    detailsForm.reset();
    detailsForm.hidden = true;
    manualTrackingForm.reset();
    manualTrackingForm.hidden = false;
    cameraButton.disabled = false;
    cameraStatus.textContent = "";
    loadRecent();
  } catch (error) {
    showError(error);
  } finally {
    submitButton.disabled = false;
  }
});

$("#cancel-return").addEventListener("click", () => {
  if (!pendingReturn) return;
  discardPendingReturn(true);
});

$("#search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  searchedTrackingNumber = $("#search-input").value.trim();
  await loadSearchResults(searchedTrackingNumber);
});

window.addEventListener("load", () => {
  updateAuthState().catch((error) => {
    $("#auth-panel").hidden = false;
    $("#auth-message").textContent = "Can't connect to Neon Auth. Check the deployed site's allowed origin in Neon Auth settings.";
    showError(error);
  });
});
