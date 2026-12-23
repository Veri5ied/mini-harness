import { z } from "zod";
import { type DomainPack, type Tool, type ToolContext, serviceOf } from "../tools/tool";

export interface RatesService {
  /** How many `to` one `from` buys, and when the rate was published. undefined for an unknown code. */
  rate(from: string, to: string): Promise<{ rate: number; asOf: string } | undefined>;
}

const rates = (ctx: ToolContext) => serviceOf<RatesService>(ctx, "currency");

const input = z.strictObject({
  amount: z.number().positive().describe("The amount to convert"),
  from: z.string().regex(/^[A-Za-z]{3}$/).describe("ISO currency code, such as USD"),
  to: z.string().regex(/^[A-Za-z]{3}$/).describe("ISO currency code, such as NGN"),
});

/** Money to two places, with thousands separators: the sum is done here, never by the model. */
const money = (n: number, code: string) => `${code} ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const convert: Tool<z.infer<typeof input>> = {
  name: "currency_convert",
  description:
    "Convert money between currencies at today's market rate, worked out exactly. Say it is the market rate: banks and exchange bureaus give a different one.",
  input,
  kind: "read",
  approval: "never",
  external: false,
  async run(args, ctx) {
    const from = args.from.toUpperCase();
    const to = args.to.toUpperCase();
    const found = from === to ? { rate: 1, asOf: "" } : await rates(ctx).rate(from, to);
    if (!found) return { content: `${from} or ${to} isn't a currency code the rates know.`, isError: true };
    const result = Math.round(args.amount * found.rate * 100) / 100;
    return {
      content: `${money(args.amount, from)} = ${money(result, to)} at 1 ${from} = ${found.rate} ${to}${found.asOf ? ` (market rate, published ${found.asOf})` : ""}.`,
    };
  },
};

export const currencyPack: DomainPack = { name: "currency", tools: [convert] };
