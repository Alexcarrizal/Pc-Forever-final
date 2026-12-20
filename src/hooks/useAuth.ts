import { useEffect, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";

import { auth } from "@/lib/firebase";

export function useAuth() {
  const [user, setUser] = useState<User | null>(() =>
    typeof window !== "undefined" ? auth.currentUser : null,
  );
  const [loading, setLoading] = useState(() =>
    typeof window !== "undefined" ? auth.currentUser === null : true,
  );
  const [authReady, setAuthReady] = useState(() =>
    typeof window !== "undefined" ? auth.currentUser !== null : false,
  );

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(
      auth,
      (nextUser) => {
        if (!active) return;
        setUser(nextUser);
        setLoading(false);
        setAuthReady(true);
      },
      () => {
        if (!active) return;
        setUser(null);
        setLoading(false);
        setAuthReady(true);
      },
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const displayName = user?.displayName ?? user?.email ?? null;
  const avatarUrl = user?.photoURL ?? null;

  return { user, loading, authReady, displayName, avatarUrl };
}
