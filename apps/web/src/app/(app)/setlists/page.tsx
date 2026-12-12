import { redirect } from "next/navigation";

/** Setlists live on the music tab. This index keeps /setlists from 404ing. */
export default function SetlistsPage() {
  redirect("/operations?tab=music");
}
