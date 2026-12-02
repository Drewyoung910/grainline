export const CONVERSATION_MESSAGE_RECIPIENT_FUNCTIONS = Object.freeze([
  Object.freeze({
    name: "grainline_conversation_staff_report_visible",
    signature: "text",
    securityDefiner: true,
    language: "sql",
    volatility: "s",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_conversation_get",
    signature: "text,text",
    securityDefiner: false,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_conversation_pair",
    signature: "text,text",
    securityDefiner: false,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_list",
    signature: "text,text,text,timestamp without time zone,text,integer",
    securityDefiner: false,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_unread_count",
    signature: "text",
    securityDefiner: false,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_latest_custom_request",
    signature: "text,text,text",
    securityDefiner: false,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_report_target_valid",
    signature: "text,text,text,text",
    securityDefiner: false,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_export",
    signature: "text",
    securityDefiner: false,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_conversation_inbox",
    signature: "text,boolean,text,timestamp without time zone,text,integer",
    securityDefiner: false,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
]);

// These context-bound wrappers arrive with the compatible Block preparation.
// Keep them out of the predecessor inventory until that exact migration is
// recorded, otherwise historical and held-out migration stages cannot pass.
export const CONVERSATION_MESSAGE_BLOCK_PREPARATION_FUNCTIONS = Object.freeze([
  Object.freeze({
    name: "grainline_message_unread_count_owner",
    signature: "",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_conversation_inbox_owner",
    signature: "boolean,text,timestamp without time zone,text,integer",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
]);

// Direct-message email intent becomes part of the durable outbox only after
// its additive migration is present. Keep it conditional so historical
// migration stages retain their exact reviewed authority inventory.
export const CONVERSATION_MESSAGE_EMAIL_OUTBOX_FUNCTIONS = Object.freeze([
  Object.freeze({
    name: "grainline_conversation_enqueue_message_email",
    signature: "text,text,text,text,text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
]);

export function conversationMessageAuthorityFunctionsForState({
  blockPreparationApplied = false,
  blockActivationApplied = false,
  messageEmailOutboxApplied = false,
} = {}) {
  const predecessorFunctions = CONVERSATION_MESSAGE_AUTHORITY_FUNCTIONS.map(
    (entry) => (
      blockActivationApplied
      && [
        "grainline_conversation_inbox",
        "grainline_message_unread_count",
      ].includes(entry.name)
        ? Object.freeze({ ...entry, runtimeExecute: false })
        : entry
    ),
  );
  return Object.freeze([
    ...predecessorFunctions,
    ...(blockPreparationApplied
      ? CONVERSATION_MESSAGE_BLOCK_PREPARATION_FUNCTIONS
      : []),
    ...(messageEmailOutboxApplied
      ? CONVERSATION_MESSAGE_EMAIL_OUTBOX_FUNCTIONS
      : []),
  ]);
}

export const CONVERSATION_MESSAGE_SERVICE_FUNCTIONS = Object.freeze([
  Object.freeze({
    name: "grainline_conversation_lock_pair_core",
    signature: "text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: false,
  }),
  Object.freeze({
    name: "grainline_conversation_listing_core",
    signature: "text,text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: false,
  }),
  Object.freeze({
    name: "grainline_conversation_get_or_create_core",
    signature: "text,text,text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: false,
  }),
  Object.freeze({
    name: "grainline_conversation_start",
    signature: "text,text,text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_send_ordinary",
    signature: "text,text,text,text,text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_conversation_set_archived",
    signature: "text,text,boolean",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_mark_read",
    signature: "text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_conversation_claim_message_email",
    signature: "text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_send_custom_request",
    signature: "text,text,text,text,text,text,integer,text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_create_commission_interest",
    signature: "text,text,text,text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_message_send_custom_order_ready",
    signature: "text,text,text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_account_deletion_email_key_core",
    signature: "text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "i",
    parallelSafety: "s",
    runtimeExecute: false,
  }),
  Object.freeze({
    name: "grainline_account_deletion_regex_escape_core",
    signature: "text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "i",
    parallelSafety: "s",
    runtimeExecute: false,
  }),
  Object.freeze({
    name: "grainline_account_deletion_redact_text_core",
    signature: "text,text[]",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "i",
    parallelSafety: "s",
    runtimeExecute: false,
  }),
  Object.freeze({
    name: "grainline_message_redact_for_account_deletion",
    signature: "text",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
  Object.freeze({
    name: "grainline_seller_message_response_metrics",
    signature: "text,timestamp without time zone",
    securityDefiner: true,
    language: "plpgsql",
    volatility: "v",
    parallelSafety: "u",
    runtimeExecute: true,
  }),
]);

export const CONVERSATION_MESSAGE_AUTHORITY_FUNCTIONS = Object.freeze([
  ...CONVERSATION_MESSAGE_RECIPIENT_FUNCTIONS,
  ...CONVERSATION_MESSAGE_SERVICE_FUNCTIONS,
]);

export const CONVERSATION_MESSAGE_PRIVATE_FUNCTION_NAMES = Object.freeze(
  CONVERSATION_MESSAGE_AUTHORITY_FUNCTIONS
    .filter((entry) => !entry.runtimeExecute)
    .map((entry) => entry.name),
);
