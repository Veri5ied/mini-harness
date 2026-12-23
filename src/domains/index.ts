import type { DomainPack, Services } from "../tools/tool";
import { FakeCalendar, calendarPack } from "./calendar";
import { FakeDining, diningPack } from "./dining";
import { memoryPack } from "./memory";
import { FakeMessaging, messagingPack } from "./messaging";

/** Adding a domain is adding a pack here and its service below. The core does not change. */
export const DEFAULT_PACKS: DomainPack[] = [memoryPack, messagingPack, diningPack, calendarPack];

export interface FakeServices extends Services {
  dining: FakeDining;
  messaging: FakeMessaging;
  calendar: FakeCalendar;
}

export const fakeServices = (): FakeServices => ({
  dining: new FakeDining(),
  messaging: new FakeMessaging(),
  calendar: new FakeCalendar(),
});
