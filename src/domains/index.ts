import type { DomainPack, Services } from "../tools/tool";
import { calcPack } from "./calc";
import { chatPack } from "./chat";
import { calendarPack } from "./calendar";
import { currencyPack } from "./currency";
import { diningPack } from "./dining";
import { listsPack } from "./lists";
import { mapsPack } from "./maps";
import { messagingPack } from "./messaging";
import { pagePack } from "./page";
import { remindersPack } from "./reminders";
import { weatherPack } from "./weather";
import { webPack } from "./web";

/** Every domain Kid knows. Adding one is adding its pack here; the core does not change. */
export const ALL_PACKS: DomainPack[] = [
  messagingPack,
  diningPack,
  calendarPack,
  webPack,
  pagePack,
  mapsPack,
  weatherPack,
  currencyPack,
  remindersPack,
  listsPack,
  calcPack,
  chatPack,
];

/** Services the harness runs itself, on its own database: always connected. */
const BUILT_IN = new Set(["reminders", "lists", "calc", "chat"]);

/**
 * The packs whose service is really connected (decision 0021). Kid gets no tool it cannot use for
 * real: a domain with no service behind it is not offered at all.
 */
export const packsFor = (services: Services): DomainPack[] => ALL_PACKS.filter((pack) => BUILT_IN.has(pack.name) || services[pack.name] !== undefined);
