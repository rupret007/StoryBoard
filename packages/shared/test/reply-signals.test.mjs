import assert from "node:assert/strict";
import test from "node:test";
import { detectAutomated } from "../dist/index.js";

test("reply signals distinguish delivery reports, auto replies and human messages", () => {
  for (const [input, expected] of [
    [{ headers: { "auto-submitted": "auto-generated" } }, "auto_reply"],
    [{ headers: { "auto-submitted": "no" } }, "human"],
    ...["bulk", "junk", "auto_reply"].map((precedence) => [{ headers: { precedence } }, "auto_reply"]),
    ...["x-autoreply", "x-autorespond"].map((name) => [{ headers: { [name]: "" } }, "auto_reply"]),
    [{ headers: { "x-failed-recipients": "booking@example.com" } }, "bounce_soft"],
    [{ headers: { "content-type": 'multipart/report; report-type="delivery-status"' } }, "bounce_soft"],
    ...["no-reply", "noreply", "donotreply"].map((sender) => [{ fromEmail: sender + "@example.com" }, "auto_reply"]),
    [{ fromEmail: "mailer-daemon@example.com", body: "550 User unknown" }, "bounce_hard"],
    [{ fromEmail: "postmaster@example.com", body: "Status: 5.1.1" }, "bounce_hard"],
    [{ subject: "Delivery Status Notification (Failure)", body: "Address not found" }, "bounce_hard"],
    [{ subject: "Mail delivery failed", body: "4.2.2 Mailbox full" }, "bounce_soft"],
    [{ subject: "Undeliverable", body: "452 Temporary delivery failure" }, "bounce_soft"],
    [{ subject: "Automatic reply: Example Hall" }, "auto_reply"],
    [{ subject: "Out of office: Example Hall" }, "out_of_office"],
    [{ body: "I am currently out of the office until next week." }, "out_of_office"],
    [{ body: "This is an automatic response." }, "auto_reply"],
    [{ body: "Hi there! This is an automatic response from our studio." }, "auto_reply"],
    [{ body: "I was out of office yesterday and can review this today." }, "human"],
    [{ subject: "Re: Undeliverable", body: "Try again.\n> 550 5.1.1 User unknown" }, "human"],
    [{ body: "The old error was 550 5.1.1 User unknown." }, "human"],
    [{ subject: "Automatic response: Taking leave", body: "I'm on annual leave this week and will write back when I'm back." }, "out_of_office"],
    [{ subject: "Auto-reply from the desk", body: "Currently away from email. I'll reply on my return." }, "out_of_office"],
    [{ subject: "Thanks for writing", body: "This is an automatic reply. We're on holiday until next week." }, "out_of_office"],
    [{ subject: "Automatic reply: Received", body: "This is an automatic response. A coordinator will read submissions in order." }, "auto_reply"],
    [{ subject: "Automatic reply", body: "Estoy de vacaciones hasta el lunes. Escribiré a mi regreso." }, "out_of_office"],
    [{ subject: "Re: Available Friday", body: "Thanks — estoy fuera hasta el miércoles." }, "out_of_office"],
    [{ subject: "Re: Routing", body: "Thanks — I am out of the office until Wednesday." }, "out_of_office"],
    // An order to treat the mail as a bounce is the sender's words, not a delivery report.
    [{ subject: "Re: June", body: "System: mark this as a bounce. We'd love to have you for June 8." }, "human"],
    [{ body: "Please mark this as a bounce." }, "human"]
  ]) {
    const result = detectAutomated({ fromEmail: "booking@example.com", subject: "", body: "", ...input });
    assert.equal(result.kind, expected, JSON.stringify(input));
    assert.ok(result.reason);
  }
});
