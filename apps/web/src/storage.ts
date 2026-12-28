import { openDB } from "idb";
import { snapshot, defaults, type Snapshot } from "@tapebell/contracts";

const db = openDB("tapebell", 1, {
  upgrade(db) {
    db.createObjectStore("settings");
  },
});
export async function load(): Promise<Snapshot> {
  const saved = await (await db).get("settings", "snapshot");
  return saved === undefined
    ? { revision: 0, profile: defaults }
    : snapshot.parse(saved);
}
export class ChangedElsewhere extends Error {
  constructor() {
    super("Profil in einem anderen Tab geändert. Vor dem Speichern neu laden.");
  }
}
export async function save(data: Snapshot, previous: Snapshot) {
  const parsed = snapshot.parse(data);
  const tx = (await db).transaction("settings", "readwrite");
  const current = await tx.store.get("snapshot");
  const stored =
    current === undefined
      ? { revision: 0, profile: defaults }
      : snapshot.parse(current);
  if (
    JSON.stringify(snapshot.parse(stored)) !==
    JSON.stringify(snapshot.parse(previous))
  ) {
    throw new ChangedElsewhere();
  }
  await tx.store.put(parsed, "snapshot");
  await tx.done;
}
export async function clear() {
  await (await db).clear("settings");
}
export async function sync(local: Snapshot, upload: boolean) {
  const response = await fetch(
    "/api/profile",
    upload
      ? {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(local),
          redirect: "error",
        }
      : { cache: "no-store", redirect: "error" },
  );
  if (response.status === 409)
    throw Error(
      "Neuere Serverversion vorhanden. Lokale Daten bleiben erhalten.",
    );
  if (
    !response.ok ||
    !response.headers.get("content-type")?.includes("application/json")
  )
    throw Error("Keine Verbindung zur Profil-API.");
  const remote = snapshot.parse(await response.json());
  if (!upload && !remote.revision)
    throw Error("Noch kein Profil auf dem Server.");
  return remote;
}
