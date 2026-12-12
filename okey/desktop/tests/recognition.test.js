import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyCard,
  compareBoardStates,
  isValidCalibration,
  recognizeOkeyBoard,
  TEMPLATE_HEIGHT,
  TEMPLATE_WIDTH,
} from "../ui/recognition.js";

const pixelCount = TEMPLATE_WIDTH * TEMPLATE_HEIGHT * 4;
const solidPixels = (red, green = red, blue = red) => {
  const pixels = new Uint8ClampedArray(pixelCount);
  for (let index = 0; index < pixelCount; index += 4) {
    pixels[index] = red;
    pixels[index + 1] = green;
    pixels[index + 2] = blue;
    pixels[index + 3] = 255;
  }
  return pixels;
};

const layouts = Array.from({ length: 5 }, (_, index) => ({
  x: index * 0.19,
  y: 0.2,
  width: 0.1,
  height: 0.25,
}));

test("calibration requires five ordered, normalized, non-overlapping boxes", () => {
  assert.equal(isValidCalibration({ cardPositions: layouts }), true);
  assert.equal(isValidCalibration(layouts.slice(0, 4)), false);
  assert.equal(isValidCalibration([null, ...layouts.slice(1)]), false);
  assert.equal(isValidCalibration([layouts[1], layouts[0], ...layouts.slice(2)]), false);
  assert.equal(isValidCalibration([layouts[0], { ...layouts[1], x: 0.05 }, ...layouts.slice(2)]), false);
});

test("classifier accepts a clear exact template and reports its margin", () => {
  const pixels = solidPixels(0);
  const templates = [
    { card: "R1", pixels: solidPixels(0) },
    { card: "R2", pixels: solidPixels(255) },
  ];
  const result = classifyCard(pixels, templates);

  assert.equal(result.card, "R1");
  assert.equal(result.error, 0);
  assert.equal(result.margin, 1);
});

test("classifier rejects indistinguishable and low-confidence templates", () => {
  const pixels = solidPixels(100);
  const ambiguous = classifyCard(pixels, [
    { card: "R1", pixels: solidPixels(100) },
    { card: "R2", pixels: solidPixels(100) },
  ]);
  const lowConfidence = classifyCard(pixels, [
    { card: "R1", pixels: solidPixels(255) },
    { card: "R2", pixels: solidPixels(0) },
  ]);

  assert.equal(ambiguous.card, null);
  assert.equal(ambiguous.margin, 0);
  assert.equal(lowConfidence.card, null);
});

test("board recognition requires five clear and unique card matches", () => {
  const templates = Array.from({ length: 5 }, (_, index) => ({
    card: `R${index + 1}`,
    pixels: solidPixels(index * 50),
  }));
  const recognized = recognizeOkeyBoard(
    templates,
    templates.map((template) => template.pixels),
  );
  const duplicate = recognizeOkeyBoard(templates, [
    templates[0].pixels,
    templates[0].pixels,
    templates[2].pixels,
    templates[3].pixels,
    templates[4].pixels,
  ]);
  const unclear = recognizeOkeyBoard(templates, [
    templates[0].pixels,
    solidPixels(125),
    templates[2].pixels,
    templates[3].pixels,
    templates[4].pixels,
  ]);

  assert.deepEqual(recognized.cards, ["R1", "R2", "R3", "R4", "R5"]);
  assert.equal(duplicate.status, "uncertain");
  assert.match(duplicate.message, /duplicate card/i);
  assert.equal(unclear.status, "uncertain");
  assert.equal(unclear.cards, null);
});

test("board comparison distinguishes discard, scoring ambiguity, and missed actions", () => {
  const previous = ["R1", "B3", "Y5", "R7", "B8"];
  const discarded = ["B3", "Y5", "R7", "B8", "Y2"];
  const scoringHandRemoved = ["B1", "B2", "Y1", "Y2", "Y3"];
  const tooManyChanges = ["B1", "B2", "Y1", "Y2", "Y3"];

  assert.equal(compareBoardStates(previous, discarded).kind, "discard");
  const ambiguous = compareBoardStates(
    ["R1", "R2", "R3", "B1", "B2"],
    scoringHandRemoved,
  );
  assert.equal(ambiguous.kind, "pick-or-discard");
  assert.equal(ambiguous.score, 50);
  assert.equal(compareBoardStates(previous, tooManyChanges).kind, "missed-actions");
});

test("invalid board states fail closed", () => {
  assert.equal(compareBoardStates(["R1"], ["R2"]).kind, "invalid");
  assert.equal(
    compareBoardStates(["R1", "R1", "B2", "Y3", "R4"], ["R1", "B2", "Y3", "R4", "B5"]).kind,
    "invalid",
  );
});
