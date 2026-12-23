import { test } from "node:test";
import assert from "node:assert/strict";
import { choosePlants, caught, similarity } from "../eval/plant.ts";

const easy = `This form is about the vaccine.
You can say no to the vaccine.
The vaccine can have side effects like a sore arm.
Please send the form back within 7 days.
Thank you for reading this.`;

test("chooses only sentences with critical signals and removes exactly one", () => {
  const plants = choosePlants(easy, 8);
  assert.deepEqual(plants.map((p) => p.sentence), [
    "You can say no to the vaccine.",
    "The vaccine can have side effects like a sore arm.",
    "Please send the form back within 7 days.",
  ]);
  for (const p of plants) {
    assert.ok(!p.perturbed.includes(p.sentence));
    assert.equal(p.perturbed.length, easy.length - p.sentence.length);
  }
});

test("a plant is caught only when the loss is new in the perturbed run", () => {
  const p = choosePlants(easy)[2]; // deadline sentence
  const flag = { text: "You must return the form within 7 days", span: [100, 140] as [number, number] };
  assert.ok(caught(p, [], [flag]));
  assert.ok(!caught(p, [flag], [flag]));
  assert.ok(!caught(p, [], [{ text: "The vaccine is free", span: [0, 10] }]));
  assert.ok(similarity("send the form back within 7 days", "return the form within 7 days") >= 0.5);
});
