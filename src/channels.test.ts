import { beforeEach, describe, expect, test } from "bun:test";
import {
  addMember, canTakeDecks, channels, ABANDONED_MAX_MS, directory, DJ_GONE_MS, removeMember, rolesFor,
  restoreChannels, setTrack, snapshotChannels, startChannel, sweepChannels, takeDecks, trust, untrust,
} from "./channels";

const NOW = 1_000_000;
const PAT = { email: "Pat@Example.com", name: "Pat", picture: null };
const ANNA = "anna@example.com";

function live(options: Record<string, unknown> = {}) {
  return startChannel(PAT, { djName: "DJ Pat", roomName: "friday bangers", trustedEmails: [ANNA], ...options }, NOW).channel;
}

beforeEach(() => channels.clear());

describe("startChannel", () => {
  test("creates a channel owned and DJed by the owner", () => {
    const { channel, created } = startChannel(PAT, { djName: " DJ Pat ", roomName: "  ", trustedEmails: [] }, NOW);
    expect(created).toBe(true);
    expect(channel.ownerEmail).toBe("pat@example.com");
    expect(channel.ownerName).toBe("DJ Pat");
    expect(channel.roomName).toBeNull();
    expect(channel.activeDjEmail).toBe("pat@example.com");
    expect(channels.get(channel.id)).toBe(channel);
  });

  test("going live again updates the same channel", () => {
    const first = live();
    const { channel, created } = startChannel(PAT, { djName: "Pat 2", roomName: "late night", trustedEmails: [] }, NOW + 1);
    expect(created).toBe(false);
    expect(channel.id).toBe(first.id);
    expect(channel.roomName).toBe("late night");
    expect(channels.size).toBe(1);
  });

  test("trusted list is normalized and never contains the owner", () => {
    const channel = live({ trustedEmails: ["ANNA@example.com", "pat@example.com", "not-an-email", 42] });
    expect([...channel.trustedEmails]).toEqual([ANNA]);
  });

  test("falls back to the owner's name and trims long names", () => {
    const channel = startChannel(PAT, { djName: "", roomName: "x".repeat(60) }, NOW).channel;
    expect(channel.ownerName).toBe("Pat");
    expect(channel.roomName).toHaveLength(40);
  });

  test("long owner name is clamped to 30 chars", () => {
    const longName = "A".repeat(60);
    const channel = startChannel({ email: "test@example.com", name: longName, picture: null }, { djName: "" }, NOW).channel;
    expect(channel.ownerName).toHaveLength(30);
    expect(channel.ownerName).toBe("A".repeat(30));
  });

  test("re-going-live: trusted DJ keeps decks, and the trusted list is unioned (not replaced)", () => {
    const channel = live({ trustedEmails: [ANNA] });
    takeDecks(channel, ANNA, "Anna");
    expect(channel.activeDjEmail).toBe(ANNA);
    expect(channel.activeDjName).toBe("Anna");

    // Re-go-live from a second device with a different trusted list - Anna is still trusted (union), keeps decks
    startChannel(PAT, { djName: "Pat", roomName: "room2", trustedEmails: ["max@example.com"] }, NOW + 1);
    expect(channel.activeDjEmail).toBe(ANNA);
    expect(channel.activeDjName).toBe("Anna");
    expect([...channel.trustedEmails].sort()).toEqual([ANNA, "max@example.com"]);

    // Re-go-live with an empty trusted list doesn't drop anyone - only live:untrust does
    startChannel(PAT, { djName: "Pat", roomName: "room3", trustedEmails: [] }, NOW + 2);
    expect(channel.activeDjEmail).toBe(ANNA);
    expect([...channel.trustedEmails].sort()).toEqual([ANNA, "max@example.com"]);

    // Only explicitly untrusting the active DJ sends the decks back to the owner
    untrust(channel, ANNA);
    expect(channel.activeDjEmail).toBe("pat@example.com");
    expect(channel.activeDjName).toBe("Pat");
  });

  test("trusted list is capped at 50 entries, ignoring extras", () => {
    const many = Array.from({ length: 55 }, (_, i) => `user${i}@example.com`);
    const channel = startChannel(PAT, { djName: "DJ", trustedEmails: many }, NOW).channel;
    expect(channel.trustedEmails.size).toBe(50);
  });

  test("going live again cannot grow the trusted list past 50", () => {
    const batch = (start: number) => Array.from({ length: 40 }, (_, i) => `user${start + i}@example.com`);
    startChannel(PAT, { djName: "DJ", trustedEmails: batch(0) }, NOW);
    const channel = startChannel(PAT, { djName: "DJ", trustedEmails: batch(100) }, NOW).channel;
    expect(channel.trustedEmails.size).toBe(50);
  });

  test("emails longer than 254 chars are ignored", () => {
    const long = `${"a".repeat(250)}@example.com`; // > 254 chars
    expect(long.length).toBeGreaterThan(254);
    const channel = live({ trustedEmails: [long, ANNA] });
    expect([...channel.trustedEmails]).toEqual([ANNA]);
  });
});

describe("roles", () => {
  test("only the owner sees the trusted list", () => {
    const channel = live();
    expect(rolesFor(channel, "pat@example.com")).toEqual({ isOwner: true, isTrusted: false, isActiveDj: true, canQueue: true, trustedEmails: [ANNA] });
    expect(rolesFor(channel, ANNA)).toEqual({ isOwner: false, isTrusted: true, isActiveDj: false, canQueue: true, trustedEmails: [] });
    expect(rolesFor(channel, null)).toEqual({ isOwner: false, isTrusted: false, isActiveDj: false, canQueue: false, trustedEmails: [] });
  });

  test("trusted people and the owner can take the decks, others cannot", () => {
    const channel = live();
    expect(canTakeDecks(channel, ANNA)).toBe(true);
    expect(canTakeDecks(channel, "pat@example.com")).toBe(true);
    expect(canTakeDecks(channel, "max@example.com")).toBe(false);
    expect(canTakeDecks(channel, null)).toBe(false);

    takeDecks(channel, ANNA, "Anna");
    expect(channel.activeDjEmail).toBe(ANNA);
    expect(channel.activeDjName).toBe("Anna");

    takeDecks(channel, "pat@example.com", "ignored");
    expect(channel.activeDjName).toBe("DJ Pat");
  });

  test("trust adds once and refuses the owner", () => {
    const channel = live({ trustedEmails: [] });
    expect(trust(channel, "Max@Example.com")).toBe(true);
    expect(trust(channel, "max@example.com")).toBe(false);
    expect(trust(channel, "pat@example.com")).toBe(false);
    expect([...channel.trustedEmails]).toEqual(["max@example.com"]);
  });

  test("trust refuses overlong emails and more than 50 entries", () => {
    const channel = live({ trustedEmails: [] });
    const long = `${"a".repeat(250)}@example.com`;
    expect(trust(channel, long)).toBe(false);

    for (let i = 0; i < 50; i++) trust(channel, `user${i}@example.com`);
    expect(channel.trustedEmails.size).toBe(50);
    expect(trust(channel, "overflow@example.com")).toBe(false);
    expect(channel.trustedEmails.size).toBe(50);
  });

  test("untrusting the active DJ returns the decks to the owner", () => {
    const channel = live();
    takeDecks(channel, ANNA, "Anna");
    expect(untrust(channel, ANNA)).toBe(true);
    expect(channel.activeDjEmail).toBe("pat@example.com");
    expect(channel.trustedEmails.size).toBe(0);
    expect(untrust(channel, "max@example.com")).toBe(false);
  });

  test("long taker name is clamped to 30 chars", () => {
    const channel = live();
    const longName = "B".repeat(60);
    takeDecks(channel, ANNA, longName);
    expect(channel.activeDjName).toHaveLength(30);
    expect(channel.activeDjName).toBe("B".repeat(30));
  });
});

describe("members and DJ presence", () => {
  test("decks fall back to the owner when the active DJ leaves", () => {
    const channel = live();
    addMember(channel, "c-pat", { name: "DJ Pat", email: "pat@example.com", connectedAt: NOW });
    addMember(channel, "c-anna", { name: "Anna", email: ANNA, connectedAt: NOW });
    takeDecks(channel, ANNA, "Anna");

    expect(removeMember(channel, "c-anna", NOW)).toBe(true);

    expect(channel.activeDjEmail).toBe("pat@example.com");
    expect(channel.activeDjGoneSince).toBeNull();
  });

  test("DJ is marked away when nobody can take over", () => {
    const channel = live();
    addMember(channel, "c-pat", { name: "DJ Pat", email: "pat@example.com", connectedAt: NOW });
    expect(removeMember(channel, "c-pat", NOW + 5)).toBe(true);
    expect(channel.activeDjGoneSince).toBe(NOW + 5);
    expect(directory()[0].djAway).toBe(true);
  });

  test("a second device of the DJ keeps them present", () => {
    const channel = live();
    addMember(channel, "web", { name: "DJ Pat", email: "pat@example.com", connectedAt: NOW });
    addMember(channel, "mac", { name: "DJ Pat", email: "pat@example.com", connectedAt: NOW });
    expect(removeMember(channel, "web", NOW)).toBe(false);
    expect(channel.activeDjGoneSince).toBeNull();
  });

  test("returning DJ or owner clears the away state", () => {
    const channel = live();
    addMember(channel, "c-pat", { name: "DJ Pat", email: "pat@example.com", connectedAt: NOW });
    removeMember(channel, "c-pat", NOW);
    expect(addMember(channel, "c-listener", { name: "Max", email: null, connectedAt: NOW })).toBe(false);
    expect(addMember(channel, "c-pat-2", { name: "DJ Pat", email: "PAT@example.com", connectedAt: NOW })).toBe(true);
    expect(channel.activeDjGoneSince).toBeNull();
  });

  test("owner DJ leaving doesn't give decks to trusted member", () => {
    const channel = live();
    addMember(channel, "c-pat", { name: "DJ Pat", email: "pat@example.com", connectedAt: NOW });
    addMember(channel, "c-anna", { name: "Anna", email: ANNA, connectedAt: NOW });

    // Owner (Pat) is the active DJ, Anna is trusted but doesn't have decks
    expect(channel.activeDjEmail).toBe("pat@example.com");
    expect(channel.activeDjName).toBe("DJ Pat");

    // Pat's connection leaves
    expect(removeMember(channel, "c-pat", NOW)).toBe(true);

    // Decks should go to away state, not to Anna
    expect(channel.activeDjGoneSince).toBe(NOW);
    expect(channel.activeDjEmail).toBe("pat@example.com"); // still the owner
    expect(channel.activeDjName).toBe("DJ Pat"); // name unchanged
  });
});

const NONE = { ended: [], changed: [] };
const TRACK = ["https://soundcloud.com/a/b", "B", null, "https://cf.sndcdn.com/x", null] as const;

describe("sweepChannels", () => {
  test("a paused room with its DJ present never times out", () => {
    live();
    expect(sweepChannels(NOW + ABANDONED_MAX_MS * 2)).toEqual(NONE);
  });

  test("a room whose DJ has been gone for 2 minutes is abandoned, not ended", () => {
    const channel = live();
    channel.queue.push({ id: "q1", url: "u", title: null, artwork: null, addedBy: "Pat" });
    channel.activeDjGoneSince = NOW;
    expect(sweepChannels(NOW + DJ_GONE_MS - 1)).toEqual(NONE);
    expect(sweepChannels(NOW + DJ_GONE_MS)).toEqual({ ended: [], changed: [channel] });
    expect(directory()[0].roomName).toBe("friday bangers – continued");
    expect(sweepChannels(NOW + ABANDONED_MAX_MS)).toEqual(NONE);
    expect(sweepChannels(NOW + DJ_GONE_MS + ABANDONED_MAX_MS).ended).toEqual([{ channel, reason: "dj-gone" }]);
    expect(channels.size).toBe(0);
  });

  test("an abandoned room with a dry queue ends once it is empty", () => {
    const channel = live();
    addMember(channel, "c1", { name: "Guest", email: null, connectedAt: NOW });
    channel.activeDjGoneSince = NOW;
    sweepChannels(NOW + DJ_GONE_MS);
    expect(sweepChannels(NOW + DJ_GONE_MS + 1)).toEqual(NONE);
    removeMember(channel, "c1", NOW + DJ_GONE_MS + 2);
    expect(sweepChannels(NOW + DJ_GONE_MS + 3).ended).toHaveLength(1);
  });
});

describe("abandoned rooms", () => {
  function abandoned() {
    const channel = live({ roomName: "" });
    setTrack(channel, ...TRACK, NOW);
    channel.position = 42_000;
    channel.isPlaying = false; // the DJ paused, then left
    channel.queue.push({ id: "q1", url: "u", title: null, artwork: null, addedBy: "Pat" });
    channel.activeDjGoneSince = NOW;
    sweepChannels(NOW + DJ_GONE_MS);
    return channel;
  }
  const LATER = NOW + DJ_GONE_MS + 60_000;

  test("the first signed-in joiner gets the decks and the track resumes where it stopped", () => {
    const channel = abandoned();
    expect(addMember(channel, "g", { name: "Guest", email: null, connectedAt: LATER })).toBe(false);
    expect(channel.isPlaying).toBe(false);
    expect(addMember(channel, "b", { name: "Bob", email: "bob@example.com", connectedAt: LATER })).toBe(true);
    expect(rolesFor(channel, "bob@example.com").isActiveDj).toBe(true);
    expect(channel).toMatchObject({ isPlaying: true, position: 42_000, positionTimestamp: LATER });
    expect(directory()[0]).toMatchObject({ roomName: "DJ Pat – continued", activeDjName: "Bob", djAway: false });
  });

  test("the decks pass on when the borrower leaves", () => {
    const channel = abandoned();
    addMember(channel, "b", { name: "Bob", email: "bob@example.com", connectedAt: LATER });
    addMember(channel, "c", { name: "Cleo", email: "cleo@example.com", connectedAt: LATER + 1 });
    expect(removeMember(channel, "b", LATER + 2)).toBe(true);
    expect(channel.activeDjName).toBe("Cleo");
    removeMember(channel, "c", LATER + 3);
    expect(directory()[0].djAway).toBe(true);
  });

  test("the owner coming back takes the decks and the room its name", () => {
    const channel = abandoned();
    addMember(channel, "b", { name: "Bob", email: "bob@example.com", connectedAt: LATER });
    expect(addMember(channel, "p", { name: "Pat", email: PAT.email, connectedAt: LATER + 1 })).toBe(true);
    expect(channel.activeDjEmail).toBe("pat@example.com");
    expect(channel.abandonedAt).toBeNull();
    expect(directory()[0].roomName).toBeNull();
  });

  test("a trusted joiner makes the room live again", () => {
    const channel = abandoned();
    addMember(channel, "a", { name: "Anna", email: ANNA, connectedAt: LATER });
    expect(channel.activeDjEmail).toBe(ANNA);
    expect(channel.abandonedAt).toBeNull();
  });

  test("a listener already in the room gets the decks when it is abandoned", () => {
    const channel = live();
    addMember(channel, "b", { name: "Bob", email: "bob@example.com", connectedAt: NOW });
    channel.activeDjGoneSince = NOW;
    sweepChannels(NOW + DJ_GONE_MS);
    expect(channel.activeDjName).toBe("Bob");
    expect(channel.abandonedAt).toBe(NOW + DJ_GONE_MS);
  });
});

describe("directory", () => {
  test("lists busiest channels first with public fields only", () => {
    const quiet = live();
    const busy = startChannel({ email: ANNA, name: "Anna", picture: "https://x/a.png" }, { roomName: "busy" }, NOW).channel;
    addMember(busy, "c1", { name: "A", email: null, connectedAt: NOW });
    addMember(busy, "c2", { name: "B", email: null, connectedAt: NOW });

    const entries = directory();

    expect(entries.map((e) => e.id)).toEqual([busy.id, quiet.id]);
    expect(entries[0]).toEqual({
      id: busy.id, ownerName: "Anna", ownerPicture: "https://x/a.png", roomName: "busy", activeDjName: "Anna",
      djAway: false, queueTrustedOnly: false, trackTitle: null, trackUrl: null, trackArtwork: null, isPlaying: false, listenerCount: 2,
    });
  });
});

describe("snapshot across a restart", () => {
  test("restores rooms without their connections, DJ away since the shutdown", () => {
    const channel = live();
    addMember(channel, "c1", { name: "Pat", email: "pat@example.com", connectedAt: NOW });
    setTrack(channel, "https://soundcloud.com/a/b", "Song", null, "https://cf-media/stream");
    const snapshot = JSON.parse(JSON.stringify(snapshotChannels(NOW + 5)));
    delete snapshot.channels[0].videoId; // a file written before YouTube support
    channels.clear();

    restoreChannels(snapshot);

    const restored = channels.get(channel.id)!;
    expect(restored.members.size).toBe(0);
    expect([...restored.trustedEmails]).toEqual([ANNA]);
    expect(restored.trackTitle).toBe("Song");
    expect(restored.videoId).toBeNull();
    expect(restored.activeDjGoneSince).toBe(NOW + 5);
  });

  test("a DJ who does not come back leaves the restored room abandoned, then ended", () => {
    live();
    restoreChannels(JSON.parse(JSON.stringify(snapshotChannels(NOW))));
    expect(sweepChannels(NOW + DJ_GONE_MS - 1)).toEqual(NONE);
    expect(sweepChannels(NOW + DJ_GONE_MS).changed).toHaveLength(1);
    expect(sweepChannels(NOW + DJ_GONE_MS + 1).ended.map((e) => e.reason)).toEqual(["dj-gone"]);
  });
});

describe("who can queue", () => {
  test("anyone signed in, or only owner, trusted DJs and the DJ when the room says so", () => {
    const channel = live(); // owner Pat, trusted Anna
    const canQueue = (email: string | null) => rolesFor(channel, email).canQueue;

    expect([canQueue("pat@example.com"), canQueue(ANNA), canQueue("max@example.com"), canQueue(null)]).toEqual([true, true, true, false]);

    channel.queueTrustedOnly = true;
    expect([canQueue("pat@example.com"), canQueue(ANNA), canQueue("max@example.com"), canQueue(null)]).toEqual([true, true, false, false]);

    channel.activeDjEmail = "max@example.com"; // whoever holds the decks can always queue
    expect(canQueue("max@example.com")).toBe(true);
  });
});
