import {
  COLOR_NAMES,
  addCard as addStateCard,
  cardId,
  chestForScore,
  confirmPick,
  createState,
  discardSlot,
  parseCardId,
  resetState,
  undo,
  usedCardSet,
} from "../../game.js";
import { createPolicyCache, suggest } from "../../policy.js";
import {
  compareBoardStates,
  isValidCalibration,
  loadCardTemplates,
  recognizeOkeyBoard,
  TEMPLATE_HEIGHT,
  TEMPLATE_WIDTH,
} from "./recognition.js";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const elements = {
  windows: $("windowList"),
  refreshWindows: $("refreshWindows"),
  startCapture: $("startCapture"),
  stopCapture: $("stopCapture"),
  captureStatus: $("captureStatus"),
  capturePreview: $("capturePreview"),
  previewPlaceholder: $("previewPlaceholder"),
  recognitionState: $("recognitionState"),
  frameSize: $("frameSize"),
  calibrateCards: $("calibrateCards"),
  calibrationProgress: $("calibrationProgress"),
  transitionReview: $("transitionReview"),
  transitionText: $("transitionText"),
  confirmDetectedPick: $("confirmDetectedPick"),
  confirmDetectedDiscard: $("confirmDetectedDiscard"),
  cards: $("cardPalette"),
  useSuggestion: $("useSuggestion"),
  confirmPick: $("confirmPick"),
  discardSelected: $("discardSelected"),
  undo: $("undo"),
  resetBoard: $("resetBoard"),
  board: $("board"),
  remaining: $("remainingCount"),
  score: $("score"),
  chest: $("chest"),
  recommendation: $("recommendation"),
  log: $("gameLog"),
};

const previewContext = elements.capturePreview.getContext("2d", {
  willReadFrequently: true,
});
const frameCanvas = document.createElement("canvas");
const frameContext = frameCanvas.getContext("2d", { willReadFrequently: true });
const cropCanvas = document.createElement("canvas");
cropCanvas.width = TEMPLATE_WIDTH;
cropCanvas.height = TEMPLATE_HEIGHT;
const cropContext = cropCanvas.getContext("2d", { willReadFrequently: true });

const CALIBRATION_KEY = "okey-desktop-card-layout-v1";
const CALIBRATION_COUNT = 5;
const state = createState();
let policyCache = createPolicyCache();
const selectedSlots = new Set();
let currentMove = null;
let currentSuggestion = null;
let latestFrame = null;
let frameSequence = 0;
let captureActive = false;
let captureStarting = false;
let cardTemplates = null;
let templatesError = null;
let calibration = loadSavedCalibration();
let calibrationDraft = [];
let isCalibrating = false;
let dragStart = null;
let dragCurrent = null;
let lastRecognizedCards = null;
let trackingInitialized = false;
let trackingPaused = false;
let recognitionReady = false;
let pendingTransition = null;

function loadSavedCalibration() {
  try {
    const saved = localStorage.getItem(CALIBRATION_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (isValidCalibration(parsed)) return parsed;
    elements.recognitionState.textContent = "Saved layout is invalid; calibrate the card positions again.";
    return null;
  } catch (error) {
    elements.recognitionState.textContent = `Could not load saved layout: ${error.message}`;
    return null;
  }
}

function automaticMode() {
  return captureActive && Boolean(calibration) && Boolean(cardTemplates);
}

function setRecognitionMessage(message, status = "waiting") {
  elements.recognitionState.textContent = message;
  elements.recognitionState.dataset.status = status;
}

function setCaptureUi(capturing) {
  elements.startCapture.disabled = capturing || captureStarting;
  elements.stopCapture.disabled = !capturing;
  elements.windows.disabled = capturing || captureStarting;
  elements.refreshWindows.disabled = capturing || captureStarting;
  elements.captureStatus.textContent = capturing
    ? "Live preview active"
    : "Not capturing";
  elements.captureStatus.classList.toggle("active", capturing);
  if (!capturing) {
    isCalibrating = false;
    calibrationDraft = [];
    dragStart = null;
    dragCurrent = null;
    elements.capturePreview.classList.remove("calibrating");
    elements.capturePreview.hidden = true;
    elements.previewPlaceholder.hidden = false;
    previewContext.clearRect(0, 0, elements.capturePreview.width, elements.capturePreview.height);
    elements.capturePreview.width = 0;
    elements.capturePreview.height = 0;
    frameCanvas.width = 0;
    frameCanvas.height = 0;
    elements.frameSize.textContent = "";
    latestFrame = null;
    frameSequence += 1;
    updateCalibrationControls();
  }
}

function updateCalibrationControls() {
  const canCalibrate = Boolean(latestFrame) && Boolean(cardTemplates) && !captureStarting;
  elements.calibrateCards.disabled = !canCalibrate;
  elements.calibrateCards.textContent = isCalibrating
    ? "Cancel calibration"
    : calibration
      ? "Recalibrate five cards"
      : "Calibrate five cards";
  if (isCalibrating) {
    elements.calibrationProgress.textContent =
      `Draw card ${calibrationDraft.length + 1} of ${CALIBRATION_COUNT}, left to right`;
  } else if (calibration) {
    elements.calibrationProgress.textContent = "Five positions saved on this device";
  } else if (!cardTemplates && !templatesError) {
    elements.calibrationProgress.textContent = "Loading bundled card templates…";
  } else if (templatesError) {
    elements.calibrationProgress.textContent = "Card templates could not be loaded";
  } else {
    elements.calibrationProgress.textContent = "No layout saved";
  }
}

function renderPreview(payload) {
  const sequence = ++frameSequence;
  const image = new Image();
  image.onload = () => {
    if (sequence !== frameSequence) return;
    elements.capturePreview.width = image.naturalWidth;
    elements.capturePreview.height = image.naturalHeight;
    frameCanvas.width = image.naturalWidth;
    frameCanvas.height = image.naturalHeight;
    frameContext.drawImage(image, 0, 0);
    previewContext.drawImage(image, 0, 0);
    drawCalibrationOverlay();
    elements.capturePreview.hidden = false;
    elements.previewPlaceholder.hidden = true;
    elements.frameSize.textContent = `${payload.width} × ${payload.height}`;
    latestFrame = payload;
    updateCalibrationControls();
    updateRecognition();
  };
  image.onerror = () => {
    if (sequence === frameSequence) {
      setRecognitionMessage("Could not decode the in-memory preview frame.", "error");
    }
  };
  image.src = `data:image/jpeg;base64,${payload.jpegBase64}`;
}

function drawCalibrationOverlay() {
  previewContext.save();
  previewContext.lineWidth = Math.max(2, elements.capturePreview.width / 640);
  previewContext.font = `bold ${Math.max(14, elements.capturePreview.width / 45)}px sans-serif`;
  for (const [index, rect] of (calibration?.cardPositions ?? []).entries()) {
    drawNormalizedRect(rect, "#58d68d", String(index + 1));
  }
  for (const [index, rect] of calibrationDraft.entries()) {
    drawNormalizedRect(rect, "#f4d35e", String(index + 1));
  }
  if (dragStart && dragCurrent) {
    const rect = normalizedRect(dragStart, dragCurrent);
    previewContext.strokeStyle = "#f4d35e";
    previewContext.strokeRect(
      rect.x * elements.capturePreview.width,
      rect.y * elements.capturePreview.height,
      rect.width * elements.capturePreview.width,
      rect.height * elements.capturePreview.height,
    );
  }
  previewContext.restore();
}

function drawNormalizedRect(rect, color, label) {
  const x = rect.x * elements.capturePreview.width;
  const y = rect.y * elements.capturePreview.height;
  const width = rect.width * elements.capturePreview.width;
  const height = rect.height * elements.capturePreview.height;
  previewContext.strokeStyle = color;
  previewContext.fillStyle = color;
  previewContext.strokeRect(x, y, width, height);
  previewContext.fillText(label, x + 3, y + Math.max(13, elements.capturePreview.width / 50));
}

function updatePreviewOverlay() {
  if (!latestFrame || elements.capturePreview.hidden) return;
  previewContext.drawImage(frameCanvas, 0, 0);
  drawCalibrationOverlay();
}

function normalizedRect(start, end) {
  const width = elements.capturePreview.width;
  const height = elements.capturePreview.height;
  const left = Math.min(start.x, end.x);
  const top = Math.min(start.y, end.y);
  return {
    x: left / width,
    y: top / height,
    width: Math.abs(end.x - start.x) / width,
    height: Math.abs(end.y - start.y) / height,
  };
}

function pointerPoint(event) {
  const bounds = elements.capturePreview.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) *
      elements.capturePreview.width,
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) *
      elements.capturePreview.height,
  };
}

function rectanglesOverlap(first, second) {
  return first.x < second.x + second.width &&
    first.x + first.width > second.x &&
    first.y < second.y + second.height &&
    first.y + first.height > second.y;
}

function startCalibration() {
  calibrationDraft = [];
  isCalibrating = true;
  recognitionReady = false;
  elements.capturePreview.classList.add("calibrating");
  setRecognitionMessage(
    "Draw a tight box around each of the five visible cards, from left to right.",
    "needs-calibration",
  );
  refreshSolver();
  updateCalibrationControls();
  updatePreviewOverlay();
}

function cancelCalibration() {
  isCalibrating = false;
  dragStart = null;
  dragCurrent = null;
  calibrationDraft = [];
  elements.capturePreview.classList.remove("calibrating");
  updateCalibrationControls();
  updatePreviewOverlay();
  updateRecognition();
}

function saveCalibration() {
  const next = { cardPositions: calibrationDraft };
  if (!isValidCalibration(next)) {
    setRecognitionMessage("The five boxes are invalid; draw each card tightly and left to right.", "needs-calibration");
    return;
  }
  try {
    localStorage.setItem(CALIBRATION_KEY, JSON.stringify(next));
  } catch (error) {
    setRecognitionMessage(`Could not save card layout: ${error.message}`, "error");
    return;
  }
  calibration = next;
  isCalibrating = false;
  calibrationDraft = [];
  dragStart = null;
  dragCurrent = null;
  elements.capturePreview.classList.remove("calibrating");
  resetTracking();
  updateCalibrationControls();
  updatePreviewOverlay();
  updateRecognition();
}

function resetTracking() {
  resetState(state);
  policyCache = createPolicyCache();
  selectedSlots.clear();
  currentSuggestion = null;
  lastRecognizedCards = null;
  trackingInitialized = false;
  trackingPaused = false;
  recognitionReady = false;
  pendingTransition = null;
  updateTransitionReview();
  refreshSolver();
}

function refreshSolver() {
  const used = usedCardSet(state);
  currentMove = suggest(state, { cache: policyCache });
  const canRecommend = !automaticMode() || (recognitionReady && !trackingPaused && !pendingTransition);
  currentSuggestion = canRecommend ? currentMove : null;
  renderBoard();
  renderLog();
  elements.score.textContent = String(state.score);
  elements.chest.textContent = `${chestForScore(state.score)[0].toUpperCase()}${chestForScore(state.score).slice(1)} chest`;
  elements.remaining.textContent = String(Math.max(0, 24 - used.size));
  renderRecommendation();
  elements.useSuggestion.disabled = automaticMode() || !currentSuggestion;
  elements.confirmPick.disabled =
    automaticMode() ||
    selectedSlots.size !== 3 ||
    [...selectedSlots].some((slot) => !state.board[slot]);
  elements.discardSelected.disabled = automaticMode() || selectedSlots.size !== 1;
  elements.undo.disabled = automaticMode() || state.history.length === 0;
  elements.resetBoard.disabled = false;
  renderPalette(used);
}

function renderBoard() {
  elements.board.replaceChildren();
  state.board.forEach((card, slot) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "board-slot";
    if (!card) {
      button.textContent = "Empty";
      button.disabled = true;
      elements.board.append(button);
      return;
    }
    const { color, value } = parseCardId(card);
    button.dataset.cardId = card;
    button.disabled = state.consumed.has(card) || automaticMode();
    button.setAttribute("aria-label", `${COLOR_NAMES[color]} ${value}${state.consumed.has(card) ? ", consumed" : ""}`);
    button.classList.toggle("selected", selectedSlots.has(slot));
    if (currentSuggestion?.slots.includes(slot)) button.classList.add("suggested");
    if (color === "R") button.classList.add("red-card");
    else if (color === "B") button.classList.add("blue-card");
    else button.classList.add("yellow-card");
    button.textContent = `${COLOR_NAMES[color]} ${value}`;
    button.addEventListener("click", () => toggleSlot(slot));
    elements.board.append(button);
  });
}

function renderPalette(used) {
  elements.cards.replaceChildren();
  for (const [color, code] of [["red", "R"], ["blue", "B"], ["yellow", "Y"]]) {
    const row = document.createElement("div");
    row.className = "palette-row";
    for (let value = 1; value <= 8; value += 1) {
      const id = cardId(code, value);
      const button = document.createElement("button");
      button.type = "button";
      button.className = `palette-card ${color}-card`;
      button.textContent = String(value);
      button.disabled = used.has(id) || state.board.every(Boolean) || automaticMode();
      button.setAttribute("aria-label", `Add ${color} ${value}`);
      button.addEventListener("click", () => addCard(color, value));
      row.append(button);
    }
    elements.cards.append(row);
  }
}

function renderRecommendation() {
  elements.recommendation.replaceChildren();
  if (trackingPaused) {
    elements.recommendation.textContent =
      "Automatic tracking is paused. Start a fresh game or reset tracking before continuing.";
    return;
  }
  if (pendingTransition) {
    elements.recommendation.textContent =
      "Resolve the detected three-card transition before using another recommendation.";
    return;
  }
  if (automaticMode() && !recognitionReady) {
    elements.recommendation.textContent =
      "Waiting for five clear, unique card matches. Recommendations are paused while recognition is uncertain.";
    return;
  }
  if (!currentMove) {
    elements.recommendation.textContent = "Add five cards to get a recommendation.";
    return;
  }
  const sentence = document.createElement("p");
  sentence.textContent = currentMove.reasoning;
  elements.recommendation.append(sentence);
}

function renderLog() {
  elements.log.replaceChildren();
  for (const entry of state.log.slice(-6).reverse()) {
    const item = document.createElement("li");
    item.textContent = `+${entry.gained}: ${entry.hand
      .map((id) => {
        const { color, value } = parseCardId(id);
        return `${COLOR_NAMES[color]} ${value}`;
      })
      .join(" + ")}`;
    elements.log.append(item);
  }
}

function addCard(color, value) {
  if (automaticMode() || state.board.every(Boolean)) return;
  addStateCard(state, cardId(({ red: "R", blue: "B", yellow: "Y" })[color], value));
  refreshSolver();
}

function toggleSlot(slot) {
  if (automaticMode() || !state.board[slot]) return;
  if (selectedSlots.has(slot)) selectedSlots.delete(slot);
  else selectedSlots.add(slot);
  refreshSolver();
}

function updateTransitionReview() {
  const hasPending = Boolean(pendingTransition);
  elements.transitionReview.hidden = !hasPending;
  if (hasPending) {
    const cards = pendingTransition.removed
      .map(formatCard)
      .join(", ");
    elements.transitionText.textContent = `Detected removal of ${cards}. Did you pick this scoring hand or discard these cards?`;
  }
}

function formatCard(id) {
  const { color, value } = parseCardId(id);
  return `${COLOR_NAMES[color]} ${value}`;
}

function resultScoreText(transition) {
  return `+${transition.score} points (${state.score} total)`;
}

function pauseTracking(message) {
  trackingPaused = true;
  recognitionReady = false;
  pendingTransition = null;
  updateTransitionReview();
  setRecognitionMessage(message, "error");
  refreshSolver();
  return message;
}

function syncRecognizedBoard(cards) {
  if (!trackingInitialized) {
    state.board = [...cards];
    state.history = [];
    lastRecognizedCards = [...cards];
    trackingInitialized = true;
    trackingPaused = false;
    selectedSlots.clear();
    refreshSolver();
    return "Tracking started from the visible hand. Start from a fresh deal for accurate score and deck tracking.";
  }

  if (trackingPaused) return "Tracking is paused; reset tracking after starting a fresh game.";
  if (pendingTransition) return "Confirm whether the removed scoring hand was picked or discarded.";

  const transition = compareBoardStates(lastRecognizedCards, cards);
  if (transition.kind === "unchanged") {
    if (cards.some((card, index) => card !== lastRecognizedCards[index])) {
      state.board = [...cards];
      lastRecognizedCards = [...cards];
      refreshSolver();
    }
    return null;
  }
  if (transition.kind === "missed-actions") {
    return pauseTracking("More than three cards changed between frames. Tracking paused rather than guessing; reset from a fresh game.");
  }
  if (transition.kind === "invalid") {
    return pauseTracking("The recognized board transition is inconsistent. Tracking paused; reset from a fresh game.");
  }

  const addedIds = new Set(transition.added);
  if (transition.added.some((id) => state.consumed.has(id))) {
    return pauseTracking("A card reappeared after being consumed. Tracking paused; reset from a fresh game.");
  }

  if (transition.kind === "pick-or-discard") {
    pendingTransition = transition;
    updateTransitionReview();
    refreshSolver();
    return "A three-card removal needs confirmation before the solver updates.";
  }

  if (transition.kind === "discard") {
    for (const id of transition.removed) state.consumed.add(id);
  }
  for (const id of addedIds) state.consumed.delete(id);
  state.board = [...cards];
  state.history = [];
  lastRecognizedCards = [...cards];
  selectedSlots.clear();
  refreshSolver();
  return transition.kind === "discard"
    ? "Discard tracked; the recommendation uses the updated visible hand."
    : "Visible hand updated.";
}

function resolvePendingTransition(wasPicked) {
  if (!pendingTransition) return;
  const transition = pendingTransition;
  const nextCards = transition.next;
  if (transition.added.some((id) => state.consumed.has(id))) {
    pauseTracking("A card reappeared after being consumed. Tracking paused; reset from a fresh game.");
    return;
  }
  if (wasPicked) {
    const result = confirmPick(state, transition.removed.map((id) => state.board.indexOf(id)));
    if (!result.gained) {
      pauseTracking("The removed cards do not form a scoring hand. Tracking paused; reset from a fresh game.");
      return;
    }
  } else {
    for (const id of transition.removed) state.consumed.add(id);
  }
  for (const id of transition.added) state.consumed.delete(id);
  state.board = [...nextCards];
  state.history = [];
  lastRecognizedCards = [...nextCards];
  selectedSlots.clear();
  pendingTransition = null;
  updateTransitionReview();
  refreshSolver();
  setRecognitionMessage(
    wasPicked
      ? `Scoring hand confirmed: ${resultScoreText(transition)}.`
      : "Discard confirmed; the recommendation uses the updated visible hand.",
    "ready",
  );
}

function extractCardPixels(rect) {
  const frameWidth = elements.capturePreview.width;
  const frameHeight = elements.capturePreview.height;
  const x = Math.round(rect.x * frameWidth);
  const y = Math.round(rect.y * frameHeight);
  const width = Math.round(rect.width * frameWidth);
  const height = Math.round(rect.height * frameHeight);
  if (width <= 0 || height <= 0) return null;
  cropContext.clearRect(0, 0, TEMPLATE_WIDTH, TEMPLATE_HEIGHT);
  cropContext.drawImage(
    frameCanvas,
    x,
    y,
    width,
    height,
    0,
    0,
    TEMPLATE_WIDTH,
    TEMPLATE_HEIGHT,
  );
  return cropContext.getImageData(0, 0, TEMPLATE_WIDTH, TEMPLATE_HEIGHT).data;
}

function updateRecognition() {
  if (!automaticMode()) {
    recognitionReady = false;
    if (captureActive && !cardTemplates) {
      setRecognitionMessage(
        templatesError
          ? `Card templates unavailable: ${templatesError}`
          : "Loading bundled card templates…",
        templatesError ? "error" : "waiting",
      );
    } else if (captureActive && !calibration) {
      setRecognitionMessage("Calibrate the five visible card positions to enable automatic recognition.", "needs-calibration");
    } else if (!captureActive) {
      setRecognitionMessage("Waiting for a live frame.", "waiting");
    }
    return;
  }
  if (!latestFrame) {
    recognitionReady = false;
    setRecognitionMessage("Waiting for a live frame.", "waiting");
    return;
  }
  if (isCalibrating) {
    setRecognitionMessage(
      `Draw card ${calibrationDraft.length + 1} of ${CALIBRATION_COUNT}, from left to right.`,
      "needs-calibration",
    );
    return;
  }

  const pixels = calibration.cardPositions.map(extractCardPixels);
  const result = recognizeOkeyBoard(cardTemplates, pixels);
  if (result.status !== "recognized") {
    const wasReady = recognitionReady;
    recognitionReady = false;
    setRecognitionMessage(result.message, result.status);
    if (wasReady) refreshSolver();
    return;
  }
  const recoveringFromUncertainty = !recognitionReady && trackingInitialized;
  recognitionReady = true;
  const transitionMessage = syncRecognizedBoard(result.cards);
  setRecognitionMessage(
    transitionMessage ?? "Five unique cards recognized. Tracking is live.",
    pendingTransition ? "needs-confirmation" : trackingPaused ? "error" : "ready",
  );
  if (recoveringFromUncertainty && !pendingTransition && !trackingPaused) refreshSolver();
}

async function loadWindows() {
  const windows = await invoke("list_windows");
  elements.windows.replaceChildren();
  for (const window of windows) {
    const option = document.createElement("option");
    option.value = window.id;
    option.textContent = window.title;
    elements.windows.append(option);
  }
  if (windows.length === 0) {
    const option = document.createElement("option");
    option.textContent = "No capturable windows found";
    option.disabled = true;
    elements.windows.append(option);
  }
  elements.startCapture.disabled = windows.length === 0;
}

async function startCapture() {
  const windowId = elements.windows.value;
  if (!windowId) return;
  captureStarting = true;
  setCaptureUi(false);
  setRecognitionMessage("Starting local, read-only capture…", "waiting");
  if (calibration) resetTracking();
  captureActive = true;
  try {
    await invoke("start_capture", { windowId });
    setCaptureUi(true);
    updateRecognition();
  } catch (error) {
    captureActive = false;
    setCaptureUi(false);
    setRecognitionMessage(`Capture could not start: ${error}`, "error");
  } finally {
    captureStarting = false;
    elements.startCapture.disabled = !elements.windows.value;
    updateCalibrationControls();
  }
}

async function stopCapture() {
  try {
    await invoke("stop_capture");
    captureActive = false;
    setCaptureUi(false);
    setRecognitionMessage("Capture stopped. No frames were saved.", "waiting");
    refreshSolver();
  } catch (error) {
    setRecognitionMessage(`Could not stop capture cleanly: ${error}`, "error");
  }
}

function onPointerDown(event) {
  if (!isCalibrating || !latestFrame) return;
  dragStart = pointerPoint(event);
  dragCurrent = dragStart;
  elements.capturePreview.setPointerCapture(event.pointerId);
  updatePreviewOverlay();
}

function onPointerMove(event) {
  if (!isCalibrating || !dragStart) return;
  dragCurrent = pointerPoint(event);
  updatePreviewOverlay();
}

function onPointerUp(event) {
  if (!isCalibrating || !dragStart) return;
  dragCurrent = pointerPoint(event);
  const rect = normalizedRect(dragStart, dragCurrent);
  dragStart = null;
  dragCurrent = null;
  if (elements.capturePreview.hasPointerCapture(event.pointerId)) {
    elements.capturePreview.releasePointerCapture(event.pointerId);
  }
  if (rect.width < 0.015 || rect.height < 0.03) {
    setRecognitionMessage("That box is too small. Draw tightly around the whole card.", "needs-calibration");
    updatePreviewOverlay();
    return;
  }
  if (calibrationDraft.some((existing) => rectanglesOverlap(existing, rect))) {
    setRecognitionMessage("Card boxes must not overlap. Draw the next card in its own box.", "needs-calibration");
    updatePreviewOverlay();
    return;
  }
  const centerX = rect.x + rect.width / 2;
  const previous = calibrationDraft.at(-1);
  if (previous && centerX <= previous.x + previous.width / 2) {
    setRecognitionMessage("Draw the cards from left to right.", "needs-calibration");
    updatePreviewOverlay();
    return;
  }
  calibrationDraft.push(rect);
  if (calibrationDraft.length === CALIBRATION_COUNT) {
    saveCalibration();
  } else {
    setRecognitionMessage(
      `Card ${calibrationDraft.length} saved. Draw card ${calibrationDraft.length + 1} of ${CALIBRATION_COUNT}.`,
      "needs-calibration",
    );
    updateCalibrationControls();
    updatePreviewOverlay();
  }
}

elements.refreshWindows.addEventListener("click", () => {
  loadWindows().catch((error) => setRecognitionMessage(`Could not list windows: ${error}`, "error"));
});
elements.startCapture.addEventListener("click", startCapture);
elements.stopCapture.addEventListener("click", stopCapture);
elements.calibrateCards.addEventListener("click", () => {
  if (isCalibrating) cancelCalibration();
  else startCalibration();
});
elements.confirmDetectedPick.addEventListener("click", () => resolvePendingTransition(true));
elements.confirmDetectedDiscard.addEventListener("click", () => resolvePendingTransition(false));
elements.useSuggestion.addEventListener("click", () => {
  if (automaticMode() || !currentMove) return;
  selectedSlots.clear();
  for (const slot of currentMove.slots) selectedSlots.add(slot);
  refreshSolver();
});
elements.confirmPick.addEventListener("click", () => {
  if (automaticMode() || selectedSlots.size !== 3) return;
  const result = confirmPick(state, [...selectedSlots]);
  selectedSlots.clear();
  refreshSolver();
  if (!result.gained) {
    elements.recommendation.prepend(document.createTextNode("Those three cards do not score. "));
  }
});
elements.discardSelected.addEventListener("click", () => {
  if (automaticMode() || selectedSlots.size !== 1) return;
  discardSlot(state, [...selectedSlots][0]);
  selectedSlots.clear();
  refreshSolver();
});
elements.undo.addEventListener("click", () => {
  if (automaticMode() || state.history.length === 0) return;
  undo(state);
  selectedSlots.clear();
  refreshSolver();
});
elements.resetBoard.addEventListener("click", () => {
  resetTracking();
  if (automaticMode()) {
    setRecognitionMessage(
      "Tracking reset. The next clear frame becomes the starting hand; use a fresh deal for accurate score tracking.",
      "needs-calibration",
    );
  } else {
    setRecognitionMessage("Board and score reset.", "waiting");
  }
});
elements.capturePreview.addEventListener("pointerdown", onPointerDown);
elements.capturePreview.addEventListener("pointermove", onPointerMove);
elements.capturePreview.addEventListener("pointerup", onPointerUp);
elements.capturePreview.addEventListener("pointercancel", onPointerUp);

listen("capture-frame", ({ payload }) => renderPreview(payload)).catch((error) => {
  setRecognitionMessage(`Could not subscribe to capture frames: ${error}`, "error");
});
listen("capture-error", ({ payload }) => {
  captureActive = false;
  setCaptureUi(false);
  setRecognitionMessage(`Capture failed: ${payload}`, "error");
  refreshSolver();
}).catch((error) => {
  setRecognitionMessage(`Could not subscribe to capture errors: ${error}`, "error");
});
listen("capture-stopped", () => {
  captureActive = false;
  setCaptureUi(false);
  setRecognitionMessage("Capture stopped. No frames were saved.", "waiting");
  refreshSolver();
}).catch((error) => {
  setRecognitionMessage(`Could not subscribe to capture status: ${error}`, "error");
});

setCaptureUi(false);
updateCalibrationControls();
refreshSolver();
loadWindows().catch((error) => setRecognitionMessage(`Could not list windows: ${error}`, "error"));
loadCardTemplates()
  .then((templates) => {
    cardTemplates = templates;
    updateCalibrationControls();
    updateRecognition();
  })
  .catch((error) => {
    templatesError = error.message;
    updateCalibrationControls();
    setRecognitionMessage(`Card templates unavailable: ${templatesError}`, "error");
  });
