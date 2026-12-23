import type { DomainPack, Services } from "../tools/tool";
import { FakeCalendar, calendarPack } from "./calendar";
import { FakeDining, diningPack } from "./dining";
import { memoryPack } from "./memory";
import { FakeMessaging, messagingPack } from "./messaging";
import { FakeWeb, type WebService, webPack } from "./web";

/** Adding a domain is adding a pack here and its service below. The core does not change. */
export const DEFAULT_PACKS: DomainPack[] = [memoryPack, messagingPack, diningPack, calendarPack, webPack];

export interface FakeServices extends Services {
  dining: FakeDining;
  messaging: FakeMessaging;
  calendar: FakeCalendar;
  /** Fake in tests; the playground puts real search here when it has an OpenRouter key. */
  web: WebService;
}

export const fakeServices = (): FakeServices => ({
  dining: new FakeDining(),
  messaging: new FakeMessaging(),
  calendar: new FakeCalendar(),
  web: new FakeWeb(),
});
