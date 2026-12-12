import { COLORS, VALUES, scoreHand } from "../../game.js";

export const TEMPLATE_WIDTH = 34;
export const TEMPLATE_HEIGHT = 42;
export const MAX_TEMPLATE_ERROR = 0.14;
export const MIN_TEMPLATE_MARGIN = 0.008;

const ATLAS_WIDTH = 377;
const ATLAS_HEIGHT = 155;
const ATLAS_X = 5;
const ATLAS_COLUMN_GAP = 47;
const ATLAS_ROW_Y = [6, 55, 103];

export function isValidCalibration(value) {
  const positions = Array.isArray(value) ? value : value?.cardPositions;
  if (!Array.isArray(positions) || positions.length !== 5) return false;
  if (!positions.every((rect) =>
    rect &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.x + rect.width <= 1 &&
    rect.y + rect.height <= 1
  )) return false;

  for (let index = 0; index < positions.length; index += 1) {
    const current = positions[index];
    const center = current.x + current.width / 2;
    if (index > 0) {
      const previous = positions[index - 1];
      if (center <= previous.x + previous.width / 2) return false;
    }
    for (let other = 0; other < index; other += 1) {
      const prior = positions[other];
      if (
        current.x < prior.x + prior.width &&
        current.x + current.width > prior.x &&
        current.y < prior.y + prior.height &&
        current.y + current.height > prior.y
      ) return false;
    }
  }
  return true;
}

export function classifyCard(pixels, templates, {
  maxError = MAX_TEMPLATE_ERROR,
  minMargin = MIN_TEMPLATE_MARGIN,
} = {}) {
  const expectedLength = TEMPLATE_WIDTH * TEMPLATE_HEIGHT * 4;
  if (!pixels || pixels.length !== expectedLength || !Array.isArray(templates) || !templates.length) {
    return { card: null, closest: null, error: 1, margin: 0 };
  }

  const scores = [];
  for (const template of templates) {
    if (!template.pixels || template.pixels.length !== expectedLength) continue;

    let difference = 0;
    for (let index = 0; index < expectedLength; index += 4) {
      difference += Math.abs(pixels[index] - template.pixels[index]);
      difference += Math.abs(pixels[index + 1] - template.pixels[index + 1]);
      difference += Math.abs(pixels[index + 2] - template.pixels[index + 2]);
    }
    scores.push({
      card: template.card,
      error: difference / (TEMPLATE_WIDTH * TEMPLATE_HEIGHT * 3 * 255),
    });
  }

  scores.sort((left, right) => left.error - right.error);
  const best = scores[0];
  if (!best) return { card: null, closest: null, error: 1, margin: 0 };

  const margin = scores[1] ? scores[1].error - best.error : 0;
  const accepted = best.error <= maxError && margin >= minMargin;
  return {
    card: accepted ? best.card : null,
    closest: best.card,
    error: best.error,
    margin,
    confidence: Math.max(0, 1 - best.error),
  };
}

export async function loadCardTemplates() {
  const atlas = new Image();
  await new Promise((resolve, reject) => {
    atlas.onload = resolve;
    atlas.onerror = () => reject(new Error("Could not load the bundled Okey card atlas."));
    atlas.src = "./card-atlas.png";
  });

  if (atlas.naturalWidth !== ATLAS_WIDTH || atlas.naturalHeight !== ATLAS_HEIGHT) {
    throw new Error(
      `The card atlas must be ${ATLAS_WIDTH} x ${ATLAS_HEIGHT}; found ${atlas.naturalWidth} x ${atlas.naturalHeight}.`,
    );
  }

  const canvas = document.createElement("canvas");
  canvas.width = TEMPLATE_WIDTH;
  canvas.height = TEMPLATE_HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not create the card-template canvas.");
  context.imageSmoothingEnabled = true;

  const templates = [];
  for (let row = 0; row < COLORS.length; row += 1) {
    for (let column = 0; column < VALUES.length; column += 1) {
      context.clearRect(0, 0, TEMPLATE_WIDTH, TEMPLATE_HEIGHT);
      context.drawImage(
        atlas,
        ATLAS_X + column * ATLAS_COLUMN_GAP,
        ATLAS_ROW_Y[row],
        TEMPLATE_WIDTH,
        TEMPLATE_HEIGHT,
        0,
        0,
        TEMPLATE_WIDTH,
        TEMPLATE_HEIGHT,
      );
      templates.push({
        card: `${COLORS[row]}${VALUES[column]}`,
        pixels: context.getImageData(0, 0, TEMPLATE_WIDTH, TEMPLATE_HEIGHT).data,
      });
    }
  }
  return templates;
}

export function recognizeOkeyBoard(templates, cardPixels) {
  if (!Array.isArray(cardPixels) || cardPixels.length !== 5) {
    return {
      status: "needs-calibration",
      cards: null,
      observations: [],
      message: "Drag a tight box around each of the five cards, from left to right.",
    };
  }
  if (!Array.isArray(templates) || templates.length === 0) {
    return {
      status: "templates-loading",
      cards: null,
      observations: [],
      message: "Loading the bundled card templates.",
    };
  }

  const observations = cardPixels.map((pixels, slot) => ({ slot, ...classifyCard(pixels, templates) }));
  const uncertain = observations.find((observation) => !observation.card);
  if (uncertain) {
    return {
      status: "uncertain",
      cards: null,
      observations,
      message: `Card ${uncertain.slot + 1} is unclear (closest match ${uncertain.closest ?? "none"}).`,
    };
  }

  const cards = observations.map((observation) => observation.card);
  if (new Set(cards).size !== cards.length) {
    return {
      status: "uncertain",
      cards: null,
      observations,
      message: "A duplicate card was detected; check the calibration boxes.",
    };
  }

  return {
    status: "recognized",
    cards,
    observations,
    message: `Recognized ${cards.join(" · ")}.`,
  };
}

export function compareBoardStates(previous, next) {
  if (
    !Array.isArray(previous) ||
    !Array.isArray(next) ||
    previous.length !== 5 ||
    next.length !== 5 ||
    previous.some((card) => typeof card !== "string") ||
    next.some((card) => typeof card !== "string") ||
    new Set(previous).size !== 5 ||
    new Set(next).size !== 5
  ) return { kind: "invalid" };

  const removed = previous.filter((card) => !next.includes(card));
  const added = next.filter((card) => !previous.includes(card));
  if (removed.length !== added.length) return { kind: "invalid", removed, added, next };
  if (removed.length === 0) return { kind: "unchanged", added, removed, next };
  if (removed.length > 3) return { kind: "missed-actions", added, removed, next };

  const scored = removed.length === 3 ? scoreHand(removed) : null;
  if (scored?.score > 0) {
    return {
      kind: "pick-or-discard",
      added,
      removed,
      next,
      score: scored.score,
      label: scored.label,
    };
  }
  return { kind: "discard", added, removed, next };
}
