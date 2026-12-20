import { redirect } from "next/navigation";

export default function LegacyBookingPage() {
  redirect("/booking?tab=venues#market-sprints");
}
