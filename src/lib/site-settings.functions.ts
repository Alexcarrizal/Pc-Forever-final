import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
import { z } from "zod";

import {
  assertFirebaseAdmin,
  db,
  handleFirestoreError,
  OperationType,
} from "@/lib/firebase";
import {
  DEFAULT_LAYAWAY_INFO_TEXT,
  normalizeEnabledPaymentMethods,
  type PublicPaymentMethodKey,
} from "@/lib/financing-public";

export type SiteSettings = {
  maintenance_mode: boolean;
  maintenance_title: string;
  maintenance_message: string;
  transfer_enabled: boolean;
  transfer_discount: number;
  wholesale_enabled: boolean;
  wholesale_discount: number;
  wholesale_min_qty: number;
  msi_enabled_months: number[];
  enabled_payment_methods: PublicPaymentMethodKey[];
  layaway_enabled: boolean;
  layaway_info_text: string;
};

const ALLOWED_SITE_PAYMENT_METHODS: readonly PublicPaymentMethodKey[] = [
  "convenir",
  "efectivo",
  "transferencia",
];

export const SITE_SETTINGS_DEFAULTS: SiteSettings = {
  maintenance_mode: false,
  maintenance_title: "Sitio en construcción",
  maintenance_message: "Estamos actualizando nuestra página. Vuelve pronto.",
  transfer_enabled: false,
  transfer_discount: 3,
  wholesale_enabled: false,
  wholesale_discount: 5,
  wholesale_min_qty: 3,
  msi_enabled_months: [],
  enabled_payment_methods: [...ALLOWED_SITE_PAYMENT_METHODS],
  layaway_enabled: false,
  layaway_info_text: DEFAULT_LAYAWAY_INFO_TEXT,
};

export async function getSiteSettings(): Promise<SiteSettings> {
  if (typeof window === "undefined") {
    return SITE_SETTINGS_DEFAULTS;
  }
  const path = "site_settings/main";
  try {
    const snap = await getDoc(doc(db, "site_settings", "main"));
    if (!snap.exists()) return SITE_SETTINGS_DEFAULTS;
    const data = snap.data();
    const rawMethods = normalizeEnabledPaymentMethods(data["enabled_payment_methods"]).filter((m) =>
      ALLOWED_SITE_PAYMENT_METHODS.includes(m),
    );
    return {
      maintenance_mode:
        typeof data["maintenance_mode"] === "boolean"
          ? data["maintenance_mode"]
          : SITE_SETTINGS_DEFAULTS.maintenance_mode,
      maintenance_title:
        typeof data["maintenance_title"] === "string" && data["maintenance_title"].trim()
          ? data["maintenance_title"]
          : SITE_SETTINGS_DEFAULTS.maintenance_title,
      maintenance_message:
        typeof data["maintenance_message"] === "string" && data["maintenance_message"].trim()
          ? data["maintenance_message"]
          : SITE_SETTINGS_DEFAULTS.maintenance_message,
      transfer_enabled:
        typeof data["transfer_enabled"] === "boolean"
          ? data["transfer_enabled"]
          : SITE_SETTINGS_DEFAULTS.transfer_enabled,
      transfer_discount: Number(
        data["transfer_discount"] ?? SITE_SETTINGS_DEFAULTS.transfer_discount,
      ),
      wholesale_enabled:
        typeof data["wholesale_enabled"] === "boolean"
          ? data["wholesale_enabled"]
          : SITE_SETTINGS_DEFAULTS.wholesale_enabled,
      wholesale_discount: Number(
        data["wholesale_discount"] ?? SITE_SETTINGS_DEFAULTS.wholesale_discount,
      ),
      wholesale_min_qty: Number(
        data["wholesale_min_qty"] ?? SITE_SETTINGS_DEFAULTS.wholesale_min_qty,
      ),
      msi_enabled_months: [],
      enabled_payment_methods:
        rawMethods.length > 0 ? rawMethods : [...ALLOWED_SITE_PAYMENT_METHODS],
      layaway_enabled: false,
      layaway_info_text:
        typeof data["layaway_info_text"] === "string" &&
        data["layaway_info_text"].trim().length > 0
          ? data["layaway_info_text"]
          : DEFAULT_LAYAWAY_INFO_TEXT,
    };
  } catch (error) {
    console.warn("Could not read site_settings/main, using defaults:", path, error);
    return SITE_SETTINGS_DEFAULTS;
  }
}

export const siteSettingsSchema = z.object({
  maintenance_mode: z.boolean(),
  maintenance_title: z.string().min(1).max(120),
  maintenance_message: z.string().min(1).max(600),
});

export async function saveSiteSettings({ data }: { data: unknown }): Promise<{ ok: true }> {
  await assertFirebaseAdmin();
  const parsed = siteSettingsSchema.parse(data);
  const current = await getSiteSettings();
  const path = "site_settings/main";
  try {
    await setDoc(doc(db, "site_settings", "main"), {
      ...current,
      maintenance_mode: parsed.maintenance_mode,
      maintenance_title: parsed.maintenance_title.trim().slice(0, 120),
      maintenance_message: parsed.maintenance_message.trim().slice(0, 600),
      updated_at: serverTimestamp(),
    });
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
