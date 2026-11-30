import assert from "node:assert/strict";
import { test } from "node:test";
import { finalAnswer, questionMessage } from "./feed.ts";
import { answerSection, graderPrompt, parseVerdict } from "./judge.ts";

test("the answer is the last post with an exact answer, else the last post", () => {
	assert.equal(finalAnswer([]), "");
	assert.equal(finalAnswer(["searching…", "Exact Answer: Lyon", "anything else?"]), "Exact Answer: Lyon");
	assert.equal(finalAnswer(["one", "two"]), "two");
});

test("both runtimes are told the two commands, their budget and the answer's format", () => {
	const message = questionMessage({ id: "1", question: "Who?" });
	for (const part of [
		'`search "<query>"`',
		"`get_document <docid>`",
		"answer 200 times",
		"Question: Who?",
		"Exact Answer:",
		"Confidence:",
	])
		assert.ok(message.includes(part), part);
});

test("the grader's template is filled once, so a response cannot fill it further", () => {
	const prompt = graderPrompt("Q?", "I say {correct_answer}", "Paris");
	assert.ok(prompt.includes("[response]: I say {correct_answer}"));
	assert.ok(prompt.includes("[correct_answer]: Paris"));
	assert.ok(prompt.includes("between 0|\\%| and 100|\\%|"));
});

test("a verdict is read plain or in markdown, and a reply without one has none", () => {
	assert.deepEqual(parseVerdict("extracted_final_answer: Lyon\nreasoning: same\ncorrect: yes\nconfidence: 80%"), {
		correct: true,
		extracted: "Lyon",
		confidence: 80,
	});
	assert.deepEqual(parseVerdict("**extracted_final_answer:** None\n**correct:** no\n**confidence:** 100"), {
		correct: false,
		extracted: "None",
		confidence: 100,
	});
	assert.equal(parseVerdict("reasoning: the answers differ"), null);
});

test("the answer section is the post from its last explanation on", () => {
	const post = "Update: a dead end.\n\nExplanation: it is X [3].\n\nExact Answer: X\nConfidence: 15%";
	assert.equal(answerSection(post), "Explanation: it is X [3].\n\nExact Answer: X\nConfidence: 15%");
	assert.equal(answerSection("**Explanation:** a\nExplanation: b\nExact Answer: c"), "Explanation: b\nExact Answer: c");
	assert.equal(answerSection("no format at all"), null);
});
