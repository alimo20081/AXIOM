// AXIOM — notification categories (Wave 3, Phase H).
// Closed set; DB CHECK + zod both reference these values. A preference row
// with category "ALL" acts as a global master switch honored by the backend
// dispatcher (muted ⇒ no push for ANY category; the in-app record remains).
export const NOTIFICATION_CATEGORIES = [
  "TIMETABLE_PUBLISHED",
  "DEMAND_REVIEWED",
  "ANNOUNCEMENT",
  "SYSTEM",
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Meta-category for preferences: enabled=false or mutedUntil mutes ALL. */
export const PREFERENCE_ALL = "ALL";

export const PUSH_PROVIDERS = ["fcm"] as const;
export type PushProviderName = (typeof PUSH_PROVIDERS)[number];

/** Delivery statuses recorded per attempt (NotificationDelivery.status). */
export const DELIVERY_STATUSES = [
  "SENT",
  "FAILED",
  "FAILED_PERMANENT",
  "SKIPPED_MUTED",
  "SKIPPED_NO_PROVIDER",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
