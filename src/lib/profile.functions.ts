import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
import { z } from "zod";

import {
  assertFirebaseAuth,
  db,
  handleFirestoreError,
  OperationType,
  tsToIso,
} from "@/lib/firebase";

export type Profile = {
  id: string;
  full_name: string | null;
  avatar_url: string | null;
  created_at: string;
};

const updateMyProfileSchema = z.object({
  full_name: z.string().trim().max(100, "El nombre no puede superar 100 caracteres."),
});

export async function getMyProfile(): Promise<Profile | null> {
  const user = await assertFirebaseAuth();
  const path = `profiles/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, "profiles", user.uid));
    if (!snap.exists()) {
      return {
        id: user.uid,
        full_name: user.displayName ?? null,
        avatar_url: user.photoURL ?? null,
        created_at: user.metadata.creationTime ?? new Date().toISOString(),
      };
    }
    const data = snap.data();
    return {
      id: user.uid,
      full_name: typeof data["full_name"] === "string" ? data["full_name"] : null,
      avatar_url: typeof data["avatar_url"] === "string" ? data["avatar_url"] : null,
      created_at: tsToIso(data["created_at"]),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function updateMyProfile({ data }: { data: unknown }): Promise<{ ok: true }> {
  const user = await assertFirebaseAuth();
  const parsed = updateMyProfileSchema.parse(data);
  const path = `profiles/${user.uid}`;
  const ref = doc(db, "profiles", user.uid);
  try {
    const existingSnap = await getDoc(ref);
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    await setDoc(ref, {
      id: user.uid,
      full_name: parsed.full_name.trim().slice(0, 100),
      email: (user.email ?? (existingData?.["email"] as string | null) ?? null),
      avatar_url: (user.photoURL ?? (existingData?.["avatar_url"] as string | null) ?? null),
      created_at: existingData?.["created_at"] ?? serverTimestamp(),
      updated_at: serverTimestamp(),
    });
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
