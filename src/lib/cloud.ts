import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from "firebase/firestore";
import { firebaseDb, firebaseAuth } from "./firebase";
import {
  itemKey,
  parseItem,
  type LibraryItem,
  type LibraryPatch,
} from "./library";
function owned(uid: string) {
  if (!uid || firebaseAuth.currentUser?.uid !== uid)
    throw new Error("Сесія змінилася. Увійди знову.");
}
export function watchLibrary(
  uid: string,
  receive: (items: LibraryItem[], pending: boolean, cached: boolean) => void,
  failed: (error: Error) => void,
) {
  owned(uid);
  return onSnapshot(
    collection(firebaseDb, "users", uid, "library"),
    { includeMetadataChanges: true },
    (snap) => {
      try {
        const items: LibraryItem[] = [];
        for (const row of snap.docs) {
          const data = row.data({ serverTimestamps: "estimate" });
          const updatedAt =
            typeof data.updatedAt === "number"
              ? data.updatedAt
              : data.updatedAt?.toMillis?.() || 0;
          try {
            items.push(parseItem({ ...data, updatedAt }));
          } catch {
            // One damaged record is left out; the rest of the shelf stays.
          }
        }
        // Not one could be read: that is not an empty shelf.
        if (snap.docs.length && !items.length) throw new Error("damaged");
        items.sort((a, b) => b.updatedAt - a.updatedAt);
        receive(items, snap.metadata.hasPendingWrites, snap.metadata.fromCache);
      } catch {
        failed(
          new Error(
            "У хмарі є некоректний запис. Експортуй полицю перед відновленням.",
          ),
        );
      }
    },
    failed,
  );
}
export async function pushItem(uid: string, value: LibraryItem) {
  owned(uid);
  const item = parseItem(value);
  await setDoc(doc(firebaseDb, "users", uid, "library", itemKey(item)), {
    ...item,
    updatedAt: serverTimestamp(),
  });
}
export async function patchItem(
  uid: string,
  type: LibraryItem["type"],
  id: number,
  patch: LibraryPatch,
) {
  owned(uid);
  // updateDoc cannot recreate a title deleted on another device.
  await updateDoc(doc(firebaseDb, "users", uid, "library", `${type}-${id}`), {
    ...patch,
    updatedAt: serverTimestamp(),
  });
}
export async function dropItem(
  uid: string,
  type: LibraryItem["type"],
  id: number,
) {
  owned(uid);
  await deleteDoc(doc(firebaseDb, "users", uid, "library", `${type}-${id}`));
}
export async function importItems(uid: string, items: LibraryItem[]) {
  owned(uid);
  // Small atomic chunks keep imports below Firestore request limits.
  for (let start = 0; start < items.length; start += 100) {
    owned(uid);
    const batch = writeBatch(firebaseDb);
    for (const item of items.slice(start, start + 100))
      batch.set(doc(firebaseDb, "users", uid, "library", itemKey(item)), {
        ...parseItem(item),
        updatedAt: serverTimestamp(),
      });
    await batch.commit();
  }
}
