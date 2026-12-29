import assert from "node:assert/strict";
import test from "node:test";

// The build defines the engine version; the snippets module reads it when it
// builds the install lines, so define it before loading the module.
(globalThis as { __SIDEREON_VERSION__?: string }).__SIDEREON_VERSION__ = "4.16.0";
const { CAPABILITIES, FOLD_CLOSE, FOLD_OPEN, LANGUAGES, splitFold, stripFold } = await import("../src/snippets.js");

const examples = LANGUAGES.flatMap((lang) =>
  CAPABILITIES.map((cap) => ({ name: `${lang.id}/${cap.id}`, code: lang.caps[cap.id] })),
);

const count = (text: string, line: string) =>
  text.split("\n").filter((l) => l === line).length;

test("all 18 examples are present", () => {
  assert.equal(examples.length, 18);
  for (const e of examples) assert.ok(e.code.trim().length > 0, e.name);
});

test("every example has balanced fold markers on their own lines", () => {
  for (const { name, code } of examples) {
    const open = count(code, FOLD_OPEN);
    const close = count(code, FOLD_CLOSE);
    assert.equal(open, close, `${name}: ${open} open, ${close} close`);
    assert.ok(open <= 1, name);
    // A marker never shares a line with code.
    const markerMentions = code.split(FOLD_OPEN).length - 1 + code.split(FOLD_CLOSE).length - 1;
    assert.equal(markerMentions, open + close, name);
    if (open) assert.ok(splitFold(code), `${name}: fold does not split`);
  }
});

test("copied text carries no marker and matches the displayed parts", () => {
  for (const { name, code } of examples) {
    const copied = stripFold(code);
    assert.doesNotMatch(copied, /SIDEREON_FOLD/, name);
    assert.doesNotMatch(copied, /[\u0000-\u0008\u000b-\u001f\u007f ​﻿]/, name);
    const parts = splitFold(code);
    if (parts) assert.equal(`${parts.head}\n${parts.data}\n${parts.tail}`, copied, name);
  }
});

test("the Rust SPP literal fills the remaining fields from Default", () => {
  const rust = LANGUAGES.find((l) => l.id === "rust")!.caps.spp;
  assert.match(stripFold(rust), /initial_guess: [^\n]+\n {4}corrections: [^\n]+\n {4}\.\.SolveInputs::default\(\)[^\n]*\n\};/);
});

test("every SPP example switches both corrections off", () => {
  for (const l of LANGUAGES) {
    const code = stripFold(l.caps.spp);
    for (const name of ["ionosphere", "troposphere"]) {
      assert.match(code, new RegExp(`\\b${name}\\s*[:=]\\s*false\\b`, "i"), `${l.id}: ${name}`);
    }
  }
});

test("the Go SP3 constant folds its data and keeps its closing line", () => {
  const go = LANGUAGES.find((l) => l.id === "go")!.caps.spp;
  const parts = splitFold(go);
  assert.ok(parts);
  assert.match(parts.data, /PG21 {3}5939\.995958/);
  assert.match(parts.tail, /^EOF`\n/);
});

test("the Elixir install snippet follows the engine minor version", () => {
  const elixir = LANGUAGES.find((l) => l.id === "elixir")!;
  assert.equal(elixir.install, '{:sidereon, "~> 4.16"}');
});
