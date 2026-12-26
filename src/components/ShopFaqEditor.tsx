"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { notifyFormDraftChange } from "@/lib/formDraftChange";
import { FAQ_ANSWER_MAX_CHARS, FAQ_QUESTION_MAX_CHARS, SELLER_FAQ_LIMIT } from "@/lib/sellerProfileLimits";
import { codePointLength } from "@/lib/textLength";
import { normalizeUserText } from "@/lib/textNormalization";

type SavedFaq = { id: string; question: string; answer: string };
type NewFaq = { key: number; question: string; answer: string };

const fieldClass = "w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm";

// Check expanding symbols before Add turns the fields into a static row.
// Save still validates the original text after server-side sanitization.
function draftError(value: string, limit: number) {
  if (!value.trim()) return null;
  const length = codePointLength(normalizeUserText(value).trim());
  if (!length) return "Enter visible text.";
  return length > limit ? `Shorten it by ${(length - limit).toLocaleString("en-US")}.` : null;
}

/** FAQs are drafts until the profile is saved: adding or deleting one here
 * only changes what Save profile will send. Remounted (by key) after a save. */
export default function ShopFaqEditor({ faqs }: { faqs: SavedFaq[] }) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const questionRef = React.useRef<HTMLInputElement>(null);
  const limitRef = React.useRef<HTMLParagraphElement>(null);
  const focusAfterChange = React.useRef(false);
  const nextKey = React.useRef(0);
  const { pending } = useFormStatus();
  const [removed, setRemoved] = React.useState<string[]>([]);
  const [added, setAdded] = React.useState<NewFaq[]>([]);
  const [question, setQuestion] = React.useState("");
  const [answer, setAnswer] = React.useState("");

  const changed = () => notifyFormDraftChange(rootRef.current);
  const total = faqs.length - removed.length + added.length;
  const full = total >= SELLER_FAQ_LIMIT;
  const started = Boolean(question.trim() || answer.trim());
  const typed = Boolean(question.trim() && answer.trim());
  const questionError = draftError(question, FAQ_QUESTION_MAX_CHARS);
  const answerError = draftError(answer, FAQ_ANSWER_MAX_CHARS);
  const ready = typed && !questionError && !answerError;
  // Send incomplete drafts too so whitespace cannot silently discard an answer.
  const toAdd = [...added, ...(started ? [{ question, answer }] : [])].map((faq) => ({ question: faq.question, answer: faq.answer }));

  // Adding the last FAQ swaps the fields for a limit notice. Wait until
  // that change commits before moving focus in either direction.
  React.useLayoutEffect(() => {
    if (!focusAfterChange.current) return;
    focusAfterChange.current = false;
    (questionRef.current ?? limitRef.current)?.focus();
  }, [added]);

  function add() {
    // Too long stays in the fields, where it can still be shortened.
    if (!ready || full || pending) return;
    focusAfterChange.current = true;
    setAdded((current) => [...current, { key: nextKey.current++, question: question.trim(), answer: answer.trim() }]);
    setQuestion("");
    setAnswer("");
    changed();
  }

  return (
    <div ref={rootRef} className="space-y-4">
      <input type="hidden" name="faqChangesJson" value={JSON.stringify({ add: toAdd, remove: removed })} />

      {faqs.length + added.length === 0 ? (
        <p className="text-sm text-neutral-500">No FAQs yet.</p>
      ) : (
        <ul className="divide-y divide-neutral-100">
          {faqs.map((faq) => {
            const gone = removed.includes(faq.id);
            return (
              <li key={faq.id} className="flex items-start justify-between gap-4 py-3 first:pt-0">
                <div className={`min-w-0 flex-1 transition-opacity ${gone ? "opacity-45" : ""}`}>
                  <p className={`text-sm font-medium ${gone ? "line-through" : ""}`}>{faq.question}</p>
                  {gone
                    ? <p className="mt-1 text-sm text-neutral-600">Deleted when you save</p>
                    : <p className="mt-1 whitespace-pre-line break-words text-sm text-neutral-600">{faq.answer}</p>}
                </div>
                <button
                  type="button"
                  disabled={pending || (gone && (full || (started && total + 1 >= SELLER_FAQ_LIMIT)))}
                  onClick={() => {
                    setRemoved((current) => gone ? current.filter((id) => id !== faq.id) : [...current, faq.id]);
                    changed();
                  }}
                  aria-label={`${gone ? "Keep" : "Delete"} FAQ: ${faq.question}`}
                  className={`btn btn-sm shrink-0 ${gone ? "btn-secondary" : "btn-danger"}`}
                >
                  {gone ? "Undo" : "Delete"}
                </button>
              </li>
            );
          })}
          {added.map((faq) => (
            <li key={`new-${faq.key}`} className="flex items-start justify-between gap-4 py-3 first:pt-0">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {faq.question}{" "}
                  <span className="ml-1 rounded-full bg-[#EFEAE0] px-2 py-0.5 text-xs font-medium text-neutral-700">Not saved yet</span>
                </p>
                <p className="mt-1 whitespace-pre-line break-words text-sm text-neutral-600">{faq.answer}</p>
              </div>
              <button
                type="button"
                disabled={pending}
                onClick={(event) => {
                  focusAfterChange.current = event.detail === 0;
                  setAdded((current) => current.filter((other) => other.key !== faq.key));
                  changed();
                }}
                aria-label={`Remove FAQ: ${faq.question}`}
                className="btn btn-sm btn-danger shrink-0"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {full ? (
        <p ref={limitRef} role="status" tabIndex={-1} className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          You can add up to {SELLER_FAQ_LIMIT} FAQs.
        </p>
      ) : (
        <div className="space-y-3 rounded-2xl bg-[#F7F5F0] p-4">
          <h3 className="text-sm font-medium">Add a FAQ</h3>
          <div>
            <label htmlFor="profile-faq-question" className="mb-1 block text-xs text-neutral-600">Question</label>
            <input
              ref={questionRef}
              id="profile-faq-question"
              disabled={pending}
              autoComplete="off"
              aria-describedby="profile-faq-question-limit"
              aria-invalid={questionError ? true : undefined}
              // Half a FAQ can't be saved, so the browser asks for the rest.
              required={Boolean(answer.trim())}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                add();
              }}
              className={fieldClass}
              placeholder="e.g. Can you match an existing finish?"
            />
            <p id="profile-faq-question-limit" className={`mt-1 text-xs ${questionError ? "text-red-700" : "text-neutral-500"}`}>
              Up to {FAQ_QUESTION_MAX_CHARS} characters. {questionError}
            </p>
          </div>
          <div>
            <label htmlFor="profile-faq-answer" className="mb-1 block text-xs text-neutral-600">Answer</label>
            <textarea
              id="profile-faq-answer"
              disabled={pending}
              autoComplete="off"
              aria-describedby="profile-faq-answer-limit"
              aria-invalid={answerError ? true : undefined}
              required={Boolean(question.trim())}
              rows={3}
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              className={fieldClass}
              placeholder="Your answer..."
            />
            <p id="profile-faq-answer-limit" className={`mt-1 text-xs ${answerError ? "text-red-700" : "text-neutral-500"}`}>
              Up to {FAQ_ANSWER_MAX_CHARS.toLocaleString("en-US")} characters. {answerError}
            </p>
          </div>
          <button type="button" onClick={add} disabled={!ready || pending} className="btn btn-sm btn-secondary">
            Add FAQ
          </button>
        </div>
      )}
    </div>
  );
}
