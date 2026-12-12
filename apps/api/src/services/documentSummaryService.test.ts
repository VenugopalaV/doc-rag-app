import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDocumentSummary } from "./documentSummaryFormat";

test("parses three-to-five summary bullets and exactly three questions", () => {
  const result = parseDocumentSummary(
    JSON.stringify({
      summary: ["First point", "Second point", "Third point"],
      suggestedQuestions: ["Question one?", "Question two?", "Question three?"],
    })
  );

  assert.equal(result.summary, "- First point\n- Second point\n- Third point");
  assert.deepEqual(result.suggestedQuestions, [
    "Question one?",
    "Question two?",
    "Question three?",
  ]);
});

test("rejects malformed or out-of-range model output", () => {
  assert.throws(() => parseDocumentSummary("not json"));
  assert.throws(() =>
    parseDocumentSummary(
      JSON.stringify({
        summary: ["Only one bullet"],
        suggestedQuestions: ["Question one?", "Question two?", "Question three?"],
      })
    )
  );
  assert.throws(() =>
    parseDocumentSummary(
      JSON.stringify({
        summary: ["One", "Two", "Three"],
        suggestedQuestions: ["Only one question?"],
      })
    )
  );
});
