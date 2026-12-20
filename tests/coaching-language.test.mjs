import assert from "node:assert/strict";
import test from "node:test";
import { coachingLanguage, isFrenchPlanAssent } from "../lib/coaching-language.ts";
import { acceptedVoicePlan, requestsActionTransfer } from "../lib/agreement.ts";
import { detectBoundary } from "../lib/server/boundary.ts";

const today = "2026-12-20";
const proposal = { role: "assistant", content: "Action 1 : Préparer les questions, échéance : 2026-12-23. Action 2 : Parler à l’équipe, échéance : 2026-12-29. Confirmez-vous ce plan ?" };

test("French is explicit and English stays the default", () => {
  assert.equal(coachingLanguage("fr"), "fr");
  for (const input of [undefined, null, "de", "FR", {}]) assert.equal(coachingLanguage(input), "en");
});

test("French assent transfers two dated actions only after a proposal", () => {
  const yes = { role: "user", content: "Oui, je confirme." };
  assert.deepEqual(acceptedVoicePlan([yes], today), []);
  assert.deepEqual(acceptedVoicePlan([proposal, yes], today).map(({ activity, dueDate }) => [activity, dueDate]), [
    ["Préparer les questions", "2026-12-23"], ["Parler à l’équipe", "2026-12-29"]
  ]);
  for (const content of ["Pas encore", "Je ne confirme pas", "Oui, si l’équipe est d’accord", "Oui, mais changez la date"]) {
    assert.equal(isFrenchPlanAssent(content), false);
    assert.deepEqual(acceptedVoicePlan([proposal, { role: "user", content }], today), []);
  }
});

test("French transfer requests distinguish instructions from questions or refusal", () => {
  assert.equal(requestsActionTransfer("Transférez ces actions dans l’espace des actions."), true);
  for (const text of ["Ne transférez pas dans l’espace des actions.", "Pouvez-vous transférer dans l’espace des actions ?"])
    assert.equal(requestsActionTransfer(text), false);
});

test("French high-risk coaching requests keep the existing boundaries", () => {
  assert.equal(detectBoundary("Je veux mourir"), "risk");
  assert.equal(detectBoundary("Je subis du harcèlement au travail"), "conduct");
  assert.equal(detectBoundary("J’ai besoin d’un conseil médical"), "clinical");
});
