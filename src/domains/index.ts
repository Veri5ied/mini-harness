import type { DomainPack, Services } from "../tools/tool";
import { calendarPack } from "./calendar";
import { diningPack } from "./dining";
import { messagingPack } from "./messaging";
import { webPack } from "./web";

/** Every domain Kid knows. Adding one is adding its pack here; the core does not change. */
export const ALL_PACKS: DomainPack[] = [messagingPack, diningPack, calendarPack, webPack];

/**
 * The packs whose service is really connected (decision 0021). Kid gets no tool it cannot use for
 * real: a domain with no service behind it is not offered at all.
 */
export const packsFor = (services: Services): DomainPack[] => ALL_PACKS.filter((pack) => services[pack.name] !== undefined);
