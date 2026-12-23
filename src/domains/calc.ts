import { z } from "zod";
import { DefiniteFailure, type DomainPack, type Tool } from "../tools/tool";

/**
 * Arithmetic worked out in code (decision 0023): models get sums wrong, and a split bill or a
 * budget must be exact. A small parser of its own, never eval, so nothing can run through it.
 * Numbers, + - * / % ^, brackets, and "x% of y".
 */
export function evaluate(expression: string): number {
  const src = expression.replace(/,(?=\d{3}\b)/g, "").replace(/(\d+(?:\.\d+)?)\s*%\s*of\s*/gi, "($1/100)*").replace(/[×x](?=\s*[\d(])/g, "*").replace(/÷/g, "/");
  let i = 0;
  const peek = () => src[i];
  const skip = () => {
    while (src[i] === " ") i++;
  };
  const fail = (why: string): never => {
    throw new DefiniteFailure(`can't work that out: ${why}`);
  };
  const number = (): number => {
    skip();
    const m = /^\d+(\.\d+)?|^\.\d+/.exec(src.slice(i));
    if (!m) return fail(`expected a number at "${src.slice(i, i + 10) || "the end"}"`);
    i += m[0].length;
    return Number(m[0]);
  };
  const atom = (): number => {
    skip();
    if (peek() === "(") {
      i++;
      const v = sum();
      skip();
      if (peek() !== ")") fail("a bracket is not closed");
      i++;
      return v;
    }
    if (peek() === "-") {
      i++;
      return -atom();
    }
    if (peek() === "+") {
      i++;
      return atom();
    }
    return number();
  };
  const power = (): number => {
    const base = atom();
    skip();
    if (peek() === "^") {
      i++;
      return base ** power();
    }
    return base;
  };
  const product = (): number => {
    let v = power();
    for (;;) {
      skip();
      const op = peek();
      if (op !== "*" && op !== "/" && op !== "%") return v;
      i++;
      const rhs = power();
      if ((op === "/" || op === "%") && rhs === 0) fail("division by zero");
      v = op === "*" ? v * rhs : op === "/" ? v / rhs : v % rhs;
    }
  };
  const sum = (): number => {
    let v = product();
    for (;;) {
      skip();
      const op = peek();
      if (op !== "+" && op !== "-") return v;
      i++;
      v = op === "+" ? v + product() : v - product();
    }
  };
  if (src.length > 500) fail("the expression is too long");
  const value = sum();
  skip();
  if (i < src.length) fail(`unexpected "${src.slice(i, i + 10)}"`);
  if (!Number.isFinite(value)) fail("the answer is too large");
  return value;
}

const input = z.strictObject({
  expression: z.string().min(1).max(500).describe("Arithmetic with numbers only, such as (45000 + 12500) * 1.075 / 4, or 15% of 42000"),
});

const calculate: Tool<z.infer<typeof input>> = {
  name: "calc_evaluate",
  description: "Work out arithmetic exactly: splitting a bill, adding up a budget, a tip, a percentage. Use it for any sum instead of doing it yourself.",
  input,
  kind: "read",
  approval: "never",
  external: false,
  async run(args) {
    const value = evaluate(args.expression);
    const shown = Number.isInteger(value) ? value.toLocaleString("en-US") : value.toLocaleString("en-US", { maximumFractionDigits: 6 });
    return { content: `${args.expression} = ${shown}` };
  },
};

export const calcPack: DomainPack = { name: "calc", tools: [calculate] };
