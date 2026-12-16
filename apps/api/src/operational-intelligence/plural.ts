/** "1 task" / "2 tasks" (and "1 opportunity" / "2 opportunities") for user-facing copy. */
export function plural(count: number, singular: string, pluralForm = singular + "s"): string {
  return count + " " + (count === 1 ? singular : pluralForm);
}
