import { createAuthClient } from "@neon/neon-js/auth";

const CONFIG = {
  authUrl: "https://ep-sweet-flower-brh4c4h7.neonauth.c-6.ap-southeast-1.aws.neon.tech/neondb/auth",
  apiBaseUrl: "https://ep-sweet-flower-brh4c4h7.apirest.c-6.ap-southeast-1.aws.neon.tech/neondb/rest/v1"
};
const authClient = createAuthClient(CONFIG.authUrl);

const $ = (selector) => document.querySelector(selector);
const scanner = $("#scanner");
const toast = $("#toast");
const cameraButton = $("#camera-toggle");
const cameraPreview = $("#camera-preview");
const cameraStatus = $("#camera-status");
const detailsForm = $("#details-form");
const conditionSelect = $("#condition");
const issueSelect = $("#issue");
let pendingReturn = null;
let scanLocked = false;
let lastScan = { value: "", time: 0 };
let toastTimer;
let cameraStream = null;
let cameraFrame = 0;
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
  $("#auth-form").hidden = authenticated;
  $("#auth-mode-toggle").hidden = authenticated;
  $("#signed-in-view").hidden = !authenticated;
  $("#app-content").hidden = !authenticated;
  $("nav").hidden = !authenticated;
  if (authenticated) {
    $("#signed-in-email").textContent = data.user?.email || session.user?.email || "Signed-in user";
    $("#auth-message").textContent = "Your account is connected.";
    loadRecent();
    scanner.focus();
  } else {
    $("#auth-message").textContent = "Sign in or create an account to use Returneye.";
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
    const result = await authClient.signOut();
    if (result?.error) throw new Error(result.error.message || "Could not sign out.");
    $("#app-content").hidden = true;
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
  rows.forEach((row) => {
    const tr = document.createElement("tr");
    [row.tracking_number, row.condition || "—", row.issue || "—"].forEach((value) => {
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
  cancelAnimationFrame(cameraFrame);
  if (zxingControls) zxingControls.stop();
  zxingControls = null;
  if (cameraStream) cameraStream.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  cameraPreview.srcObject = null;
  cameraPreview.hidden = true;
  cameraButton.textContent = "Scan with camera";
  cameraStatus.textContent = message;
}

async function detectBarcode() {
  if (!detecting || !cameraStream) return;
  try {
    const [barcode] = await cameraDetector.detect(cameraPreview);
    if (barcode?.rawValue) {
      stopCamera("Barcode detected.");
      await handleScan(barcode.rawValue);
      return;
    }
  } catch (error) {
    stopCamera("Camera scanning stopped.");
    showError(error);
    return;
  }
  if (detecting) cameraFrame = requestAnimationFrame(detectBarcode);
}

let cameraDetector;
async function startCamera() {
  if (detecting) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    notify("Camera access requires HTTPS (or localhost) and browser camera permission.");
    return;
  }
  const attempt = ++cameraAttempt;
  detecting = true;
  cameraButton.textContent = "Stop camera";
  cameraStatus.textContent = "Starting camera…";
  try {
    cameraPreview.hidden = false;
    if ("BarcodeDetector" in window) {
      const formats = await window.BarcodeDetector.getSupportedFormats();
      if (!detecting || attempt !== cameraAttempt) return;
      const supportedFormats = ["code_128", "code_39", "ean_13", "ean_8", "itf", "upc_a", "upc_e"]
        .filter((format) => formats.includes(format));
      if (!supportedFormats.length) throw new Error("This browser cannot detect common tracking barcode formats.");
      cameraDetector = new window.BarcodeDetector({ formats: supportedFormats });
      cameraStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" } }
      });
      if (!detecting || attempt !== cameraAttempt) {
        cameraStream.getTracks().forEach((track) => track.stop());
        cameraStream = null;
        return;
      }
      cameraPreview.srcObject = cameraStream;
      await cameraPreview.play();
      if (!detecting || attempt !== cameraAttempt) return;
      cameraStatus.textContent = "Point the camera at the return label barcode.";
      cameraFrame = requestAnimationFrame(detectBarcode);
    } else {
      const { BrowserMultiFormatReader } = await import("@zxing/browser");
      if (!detecting || attempt !== cameraAttempt) return;
      const reader = new BrowserMultiFormatReader();
      const controls = await reader.decodeFromVideoDevice(undefined, cameraPreview, (result, error, controls) => {
        if (!result || !detecting) return;
        const trackingNumber = result.getText();
        zxingControls = controls;
        stopCamera("Barcode detected.");
        handleScan(trackingNumber);
      });
      if (!detecting || attempt !== cameraAttempt) controls.stop();
      else {
        zxingControls = controls;
        cameraStatus.textContent = "Point the camera at the return label barcode.";
      }
    }
  } catch (error) {
    if (attempt === cameraAttempt) {
      stopCamera();
      showError(error);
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
  if (trackingNumber) params.set("tracking_number", `eq.${trackingNumber}`);
  const sort = $("#sort-order").value;
  const order = limit
    ? "created_at.desc"
    : sort.startsWith("condition")
      ? `condition.${sort.endsWith("asc") ? "asc" : "desc"}.nullslast,created_at.desc`
      : `created_at.${sort.endsWith("asc") ? "asc" : "desc"}`;
  params.set("order", order);
  if (limit) params.set("limit", String(limit));
  return `/returns?${params}`;
}

function sortRows(rows) {
  const sort = $("#sort-order").value;
  if (sort === "date-asc") return rows.slice().reverse();
  if (!sort.startsWith("condition")) return rows;
  const direction = sort.endsWith("asc") ? 1 : -1;
  return rows.slice().sort((left, right) => {
    const conditionOrder = (left.condition || "").localeCompare(right.condition || "") * direction;
    return conditionOrder || new Date(right.created_at) - new Date(left.created_at);
  });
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
$("#sort-order").addEventListener("change", refreshReturnLists);

$("#scan-tab").addEventListener("click", () => {
  $("#scan-view").hidden = false;
  $("#pc-view").hidden = true;
  $("#scan-tab").setAttribute("aria-pressed", "true");
  $("#pc-tab").setAttribute("aria-pressed", "false");
  scanner.focus();
});

$("#pc-tab").addEventListener("click", () => {
  stopCamera();
  $("#scan-view").hidden = true;
  $("#pc-view").hidden = false;
  $("#scan-tab").setAttribute("aria-pressed", "false");
  $("#pc-tab").setAttribute("aria-pressed", "true");
  $("#search-input").focus();
  loadRecent();
});

async function handleScan(rawTrackingNumber) {
  const trackingNumber = rawTrackingNumber.trim();
  if (!trackingNumber) return;
  const now = Date.now();
  if (lastScan.value === trackingNumber && now - lastScan.time < 2000) return;
  lastScan = { value: trackingNumber, time: now };
  if (scanLocked) {
    notify("Finish the current return before scanning another.");
    return;
  }
  scanLocked = true;
  try {
    const rows = await request("/returns", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ tracking_number: trackingNumber, condition: null, issue: null })
    });
    if (!rows.length || rows[0].id == null) throw new Error("Return was created but no row ID was returned. Check Data API permissions.");
    pendingReturn = { id: rows[0].id, tracking_number: trackingNumber };
    detailsForm.hidden = false;
    scanner.focus();
  } catch (error) {
    scanLocked = false;
    showError(error);
    scanner.focus();
  }
}

scanner.addEventListener("keydown", async (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  const trackingNumber = scanner.value;
  scanner.value = "";
  scanner.focus();
  await handleScan(trackingNumber);
});

detailsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingReturn || !detailsForm.reportValidity()) return;
  const saved = pendingReturn;
  const submitButton = detailsForm.querySelector("button");
  submitButton.disabled = true;
  try {
    await request(`/returns?id=eq.${encodeURIComponent(saved.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ condition: conditionSelect.value, issue: issueSelect.value })
    });
    notify(`Saved: ${saved.tracking_number}`);
    pendingReturn = null;
    scanLocked = false;
    detailsForm.reset();
    detailsForm.hidden = true;
    scanner.focus();
  } catch (error) {
    showError(error);
  } finally {
    submitButton.disabled = false;
  }
});

$("#search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  searchedTrackingNumber = $("#search-input").value.trim();
  await loadSearchResults(searchedTrackingNumber);
});

window.addEventListener("load", () => {
  updateAuthState().catch(showError);
});
