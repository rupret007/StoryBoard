import { GROKBOT_RESULT_OUTCOME_LABELS, type GrokBotReviewResult } from "@storyboard/shared";

export function GrokBotReviewDetails({ result }: { result: GrokBotReviewResult }) {
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium">{GROKBOT_RESULT_OUTCOME_LABELS[result.outcome]}</p>
      <p className="whitespace-pre-wrap break-words">{result.notes}</p>
      <dl className="grid gap-1 text-xs text-[var(--text-secondary)]">
        {result.offeredDates.length ? <div><dt className="inline font-medium">Offered dates </dt><dd className="inline">{result.offeredDates.join(", ")}</dd></div> : null}
        {result.fee ? <div><dt className="inline font-medium">Fee </dt><dd className="inline">{`${result.fee.currency} ${(result.fee.amountMinor / 100).toFixed(2)}`}</dd></div> : null}
        {result.terms ? <div><dt className="inline font-medium">Terms </dt><dd className="inline break-words">{result.terms}</dd></div> : null}
        {result.nextStep ? <div><dt className="inline font-medium">Next step </dt><dd className="inline break-words">{result.nextStep}</dd></div> : null}
      </dl>
      {result.draftReply ? (
        <details className="rounded-lg border border-[var(--border)] p-2">
          <summary className="cursor-pointer font-medium">Draft reply</summary>
          <p className="mt-2 break-words font-medium">{result.draftReply.subject}</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{result.draftReply.body}</p>
        </details>
      ) : null}
    </div>
  );
}
