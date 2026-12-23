import type { DomainPack, Services } from "../tools/tool";
import { calendarPack } from "./calendar";
import { diningPack } from "./dining";
import { messagingPack } from "./messaging";
import { pagePack } from "./page";
import { remindersPack } from "./reminders";
import { webPack } from "./web";

/** Every domain Kid knows. Adding one is adding its pack here; the core does not change. */
export const ALL_PACKS: DomainPack[] = [messagingPack, diningPack, calendarPack, webPack, pagePack, remindersPack];

/** Services the harness runs itself, on its own database: always connected. */
const BUILT_IN = new Set(["reminders"]);

/**
 * The packs whose service is really connected (decision 0021). Kid gets no tool it cannot use for
 * real: a domain with no service behind it is not offered at all.
 */
export const packsFor = (services: Services): DomainPack[] => ALL_PACKS.filter((pack) => BUILT_IN.has(pack.name) || services[pack.name] !== undefined);
