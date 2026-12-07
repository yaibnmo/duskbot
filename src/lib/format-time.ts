import { activeLocale } from "@/lib/i18n";

const DEVICE_CLOCK = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** The device's own 12 or 24 hour clock, which every time in the app follows whatever language it is written in. */
export function deviceHourCycle(): Intl.DateTimeFormatOptions["hourCycle"] {
  return DEVICE_CLOCK.resolvedOptions().hourCycle;
}

let clock: { locale: string; format: Intl.DateTimeFormat } | null = null;

/** A time of day, "22:43" or "10:43 PM": the app's language on the device's clock. */
export function formatTime(at: number) {
  const date = new Date(at);
  // toLocaleTimeString's output, where Intl.DateTimeFormat.format would throw
  if (Number.isNaN(date.getTime())) return "Invalid Date";
  const locale = activeLocale();
  if (clock?.locale !== locale) clock = { locale, format: new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", hourCycle: deviceHourCycle() }) };
  return clock.format.format(date);
}

/** A sidebar row's last-message time: the time today, "Yesterday" in the app's language, the weekday within a week,
 * else the day and month. */
export function formatRowTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(new Date(now)) - startOfDay(date)) / 86_400_000);
  const locale = activeLocale();
  if (days <= 0) return formatTime(at);
  if (days === 1) {
    const word = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-1, "day");
    return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
  }
  if (days < 7) return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(date);
}
