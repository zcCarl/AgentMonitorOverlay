import { expect, it, vi } from "vitest";
import { Session } from "./session.js";
import { DEFAULT_COWORK_OPTIONS, DEFAULT_SETTINGS, type CoworkDetail, type CoworkListItem } from "./shared.js";

const emptyCowork: CoworkListItem = {
  id: "cowork-review", title: "确认改动", goal: "", repo: "", branch: "", options: DEFAULT_COWORK_OPTIONS,
  createdBy: "策划", createdAt: 1, updatedAt: 1, endedAt: null, members: ["策划", "程序"], agents: [],
  sessions: [], lastSeq: 0, boardSeq: 0, unread: 0, readSeq: 0,
};
const withQuestion: CoworkListItem = {
  ...emptyCowork, updatedAt: 2,
  sessions: [{ id: "sub-review", title: "请确认", from: "策划", to: "程序", agent: null, state: "open", waitingOn: "程序",
    conclusion: null, createdAt: 2, updatedAt: 2, lastSeq: 1 }],
};
const detail = (cowork: CoworkListItem): CoworkDetail => ({ cowork, events: [], deliveries: [], drafts: [] });

function setup() {
  const session = new Session({ server: "http://127.0.0.1", name: "程序", role: "程序", key: "test", service: "test" });
  vi.spyOn(session.client, "threads").mockResolvedValue([]);
  vi.spyOn(session.client, "members").mockResolvedValue([]);
  vi.spyOn(session.client, "tasks").mockResolvedValue([]);
  vi.spyOn(session.client, "settings").mockResolvedValue(DEFAULT_SETTINGS);
  vi.spyOn(session.client, "cowork").mockResolvedValue(detail(emptyCowork));
  return session;
}

it("keeps a live sub-conversation when pending lists return without it", async () => {
  const session = setup();
  const first = Promise.withResolvers<CoworkListItem[]>();
  const second = Promise.withResolvers<CoworkListItem[]>();
  const lists = vi.spyOn(session.client, "coworks").mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const firstLoad = session.reload();
  const secondLoad = session.reload();
  await vi.waitFor(() => expect(lists).toHaveBeenCalledTimes(2));

  session.putCowork(withQuestion);
  first.resolve([]);
  second.resolve([emptyCowork]);
  await Promise.all([firstLoad, secondLoad]);

  expect(session.snapshot.coworks).toEqual([withQuestion]);
});

it("keeps a later completed cowork list when an earlier request returns last", async () => {
  const session = setup();
  const older = Promise.withResolvers<CoworkListItem[]>();
  const lists = vi.spyOn(session.client, "coworks").mockReturnValueOnce(older.promise).mockResolvedValueOnce([withQuestion]);
  const delayed = session.reload();
  await vi.waitFor(() => expect(lists).toHaveBeenCalledTimes(1));
  await session.reload();
  older.resolve([emptyCowork]);
  await delayed;

  expect(session.snapshot.coworks).toEqual([withQuestion]);
});

it("loading details for an open cowork leaves its live sub-conversations in place", async () => {
  const session = setup();
  const pending = Promise.withResolvers<CoworkDetail>();
  vi.mocked(session.client.cowork).mockReturnValueOnce(pending.promise);
  session.putCowork(emptyCowork);
  const load = session.loadCowork(emptyCowork.id);
  session.putCowork(withQuestion);
  pending.resolve(detail(emptyCowork));
  await load;

  expect(session.snapshot.coworks).toEqual([withQuestion]);
  expect(session.snapshot.coworkData[emptyCowork.id]).toBeDefined();
});
