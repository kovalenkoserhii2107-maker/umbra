import { collection, deleteDoc, doc, onSnapshot } from "firebase/firestore";
import { useEffect, useState } from "react";
import { firebaseDb } from "./firebase";

/** An AI assistant connected to the account (worker/src/mcpAuth.ts). */
export type Connection = {
  id: string;
  client: string;
  host: string;
  createdAt: number;
  usedAt: number;
};

const millis = (v: unknown) =>
  typeof v === "number"
    ? v
    : ((v as { toMillis?: () => number } | null)?.toMillis?.() ?? 0);

export function useConnections(uid: string | null) {
  const [list, setList] = useState<Connection[] | null>(null);
  useEffect(() => {
    if (!uid) {
      setList([]);
      return;
    }
    return onSnapshot(
      collection(firebaseDb, "users", uid, "connections"),
      (snap) =>
        setList(
          snap.docs
            .map((d) => {
              const data = d.data();
              return {
                id: d.id,
                client: String(data.client ?? "Асистент"),
                host: String(data.host ?? ""),
                createdAt: millis(data.createdAt),
                usedAt: millis(data.usedAt),
              };
            })
            .sort((a, b) => b.usedAt - a.usedAt),
        ),
      () => setList([]),
    );
  }, [uid]);
  return list;
}

/** Disconnects an assistant: its tokens stop working at once. */
export const disconnect = (uid: string, id: string) =>
  deleteDoc(doc(firebaseDb, "users", uid, "connections", id));
