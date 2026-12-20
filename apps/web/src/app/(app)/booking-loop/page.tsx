import { redirect } from "next/navigation";

export default function LegacyBookingPage() {
  redirect("/booking?tab=weekly-loop");
}
