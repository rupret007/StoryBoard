/** Only display the public time generated for a promotion, never arbitrary saved copy. */
export function changedPromotionStart(saved: unknown, current: string | null) {
  return typeof saved === "string" && saved !== current &&
    /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M [A-Z0-9:+-]{2,12}$/.test(saved)
    ? saved : undefined;
}
