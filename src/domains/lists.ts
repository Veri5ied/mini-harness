import { z } from "zod";
import { DefiniteFailure, type DomainPack, type Tool, type ToolContext, serviceOf } from "../tools/tool";

/** Notes and lists in the harness's own database (decision 0023): a built-in service, always connected. */
export interface ListService {
  add(ownerId: string, list: string, items: string[], key: string): number;
  added(key: string): number;
  show(ownerId: string, list: string): string[];
  names(ownerId: string): { list: string; count: number }[];
  remove(ownerId: string, list: string, items: string[]): string[];
}

const lists = (ctx: ToolContext) => serviceOf<ListService>(ctx, "lists");
export const listName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ").replace(/ list$/, "").slice(0, 40) || "notes";

const addInput = z.strictObject({
  list: z.string().min(1).max(40).describe('The list\'s name, such as "shopping", "to-do" or "notes"'),
  items: z.array(z.string().min(1).max(300)).min(1).max(30).describe("Each item or note, in the person's words"),
});

const add: Tool<z.infer<typeof addInput>> = {
  name: "lists_add",
  description: "Add items to one of the person's lists (shopping, to-do, packing) or save notes. A list is made the first time something goes on it.",
  input: addInput,
  kind: "write",
  approval: "never",
  external: false,
  produces: [{ name: "list_updated", meaning: "the person's list or notes now hold what they asked to add" }],
  async run(args, ctx) {
    const name = listName(args.list);
    const n = lists(ctx).add(ctx.task.ownerId, name, args.items.map((s) => s.trim()), ctx.idempotencyKey);
    const all = lists(ctx).show(ctx.task.ownerId, name);
    return { content: `Added ${n} to "${name}". It now has: ${all.join("; ")}.`, facts: { list_updated: { list: name, items: all.length } } };
  },
  async check(ctx) {
    const n = lists(ctx).added(ctx.idempotencyKey);
    return n ? { content: `The earlier add put ${n} items on the list.`, facts: { list_updated: { items: n } } } : undefined;
  },
};

const showInput = z.strictObject({ list: z.string().max(40).describe('The list\'s name, or "" to see every list') });

const show: Tool<z.infer<typeof showInput>> = {
  name: "lists_show",
  description: "Show one of the person's lists, or the names of all of them.",
  input: showInput,
  kind: "read",
  approval: "never",
  external: false,
  async run(args, ctx) {
    if (!args.list.trim()) {
      const all = lists(ctx).names(ctx.task.ownerId);
      return { content: all.length ? all.map((l) => `${l.list} (${l.count})`).join(", ") : "They have no lists yet." };
    }
    const name = listName(args.list);
    const items = lists(ctx).show(ctx.task.ownerId, name);
    return { content: items.length ? `"${name}":\n${items.map((s) => `- ${s}`).join("\n")}` : `"${name}" is empty.` };
  },
};

const removeInput = z.strictObject({
  list: z.string().min(1).max(40),
  items: z.array(z.string().min(1).max(300)).min(1).max(30).describe('Items to take off (done, bought or no longer wanted), as they appear on the list. ["*"] clears the list.'),
});

const remove: Tool<z.infer<typeof removeInput>> = {
  name: "lists_remove",
  description: "Take items off one of the person's lists, or clear it.",
  input: removeInput,
  kind: "write",
  approval: "never",
  external: false,
  async run(args, ctx) {
    const name = listName(args.list);
    const gone = lists(ctx).remove(ctx.task.ownerId, name, args.items);
    if (!gone.length) throw new DefiniteFailure(`none of those are on "${name}"`);
    return { content: `Took ${gone.length} off "${name}": ${gone.join("; ")}.` };
  },
  async check() {
    return undefined;
  },
};

export const listsPack: DomainPack = { name: "lists", tools: [add, show, remove] };
