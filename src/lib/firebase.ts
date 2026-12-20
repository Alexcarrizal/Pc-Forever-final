import { initializeApp, getApps, getApp } from "firebase/app";
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import {
  Timestamp,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";

import firebaseConfig from "../../firebase-applet-config.json";

export const BOOTSTRAP_ADMIN_EMAIL = "carrizalalex@gmail.com";
export const BOOTSTRAP_ADMIN_EMAILS = [
  "carrizalalex@gmail.com",
  "adminpcforever@gmail.com",
] as const;

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// CRITICAL: Always pass firebaseConfig.firestoreDatabaseId explicitly.
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email ?? null,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isQuotaExceededError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /quota exceeded/i.test(msg);
}

let connectionTested = false;

async function testConnection() {
  if (typeof window === "undefined" || connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
    }
  }
}

if (typeof window !== "undefined") {
  void testConnection();
}

let authReadyPromise: Promise<User | null> | null = null;

export function waitForAuthReady(): Promise<User | null> {
  if (typeof window === "undefined") {
    return Promise.resolve(null);
  }
  if (auth.currentUser) {
    return Promise.resolve(auth.currentUser);
  }
  if (!authReadyPromise) {
    authReadyPromise = new Promise<User | null>((resolve) => {
      const unsubscribe = onAuthStateChanged(
        auth,
        (user) => {
          unsubscribe();
          resolve(user);
        },
        () => {
          unsubscribe();
          resolve(null);
        },
      );
    });
  }
  return authReadyPromise;
}

export function tsToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    value &&
    typeof value === "object" &&
    "toDate" in value &&
    typeof (value as { toDate: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    return value;
  }
  return new Date().toISOString();
}

export function nullableTsToIso(value: unknown): string | null {
  if (value == null) return null;
  return tsToIso(value);
}

export function isBootstrapAdminUser(user: User | null | undefined): boolean {
  const email = user?.email?.toLowerCase() ?? "";
  return Boolean(
    user &&
      user.emailVerified &&
      email &&
      (BOOTSTRAP_ADMIN_EMAILS as readonly string[]).includes(email),
  );
}

export async function isCurrentUserAdmin(): Promise<boolean> {
  const user = await waitForAuthReady();
  if (!user || !user.emailVerified) return false;
  if (isBootstrapAdminUser(user)) return true;
  const path = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, "admins", user.uid));
    return snap.exists() && snap.data()?.["role"] === "admin";
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function assertFirebaseAuth(): Promise<User> {
  const user = await waitForAuthReady();
  if (!user) {
    throw new Error("Debes iniciar sesión para continuar.");
  }
  return user;
}

export async function assertFirebaseAdmin(): Promise<User> {
  const user = await assertFirebaseAuth();
  const ok = await isCurrentUserAdmin();
  if (!ok) {
    throw new Error("Acceso restringido a administradores.");
  }
  return user;
}

export async function ensureUserProfile(user: User): Promise<void> {
  if (!user.uid || !user.emailVerified) return;
  const profileRef = doc(db, "profiles", user.uid);
  const path = `profiles/${user.uid}`;
  try {
    const snap = await getDoc(profileRef);
    const fullName = (user.displayName ?? "").trim().slice(0, 100) || null;
    const email = (user.email ?? "").trim().slice(0, 200) || null;
    const avatarUrl = (user.photoURL ?? "").trim().slice(0, 500) || null;

    if (!snap.exists()) {
      await setDoc(profileRef, {
        id: user.uid,
        full_name: fullName,
        email,
        avatar_url: avatarUrl,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    } else {
      const existing = snap.data();
      const nextEmail = email ?? (existing["email"] as string | null) ?? null;
      const nextAvatar = avatarUrl ?? (existing["avatar_url"] as string | null) ?? null;
      const nextName =
        (existing["full_name"] as string | null) || fullName || null;
      if (
        existing["email"] !== nextEmail ||
        existing["avatar_url"] !== nextAvatar ||
        existing["full_name"] !== nextName
      ) {
        await setDoc(
          profileRef,
          {
            id: user.uid,
            full_name: nextName,
            email: nextEmail,
            avatar_url: nextAvatar,
            created_at: existing["created_at"] ?? serverTimestamp(),
            updated_at: serverTimestamp(),
          },
          { merge: false },
        );
      }
    }
  } catch (error) {
    // Non-fatal if user profile sync hits an issue during sign-in; surface structured info in console.
    console.warn("Profile sync warning:", path, error);
  }
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  await ensureUserProfile(result.user);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  authReadyPromise = null;
  await signOut(auth);
}
