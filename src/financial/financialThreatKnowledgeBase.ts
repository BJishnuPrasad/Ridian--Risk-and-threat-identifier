import type { ControlId, FinancialOperation, FinancialThreat, Severity } from '../shared/types';

/**
 * A small, curated set of financial abuse patterns for UPI and digital payments.
 * Everything the engine looks for is written down here, so the rules can be read and changed
 * without touching the analysis code.
 */

export interface OperationRule {
  label: string;
  /** How sensitive the operation is on its own, 0..30. Feeds the risk score. */
  sensitivity: number;
}

export const OPERATIONS: Record<FinancialOperation, OperationRule> = {
  payment_initiation: { label: 'Payment initiation', sensitivity: 30 },
  payment_confirmation: { label: 'Payment confirmation', sensitivity: 30 },
  collect_request: { label: 'UPI collect request', sensitivity: 30 },
  qr_payment: { label: 'QR payment', sensitivity: 30 },
  refund: { label: 'Refund', sensitivity: 25 },
  beneficiary_change: { label: 'Beneficiary change', sensitivity: 25 },
  credential_reset: { label: 'Password, PIN or contact change', sensitivity: 25 },
  authentication: { label: 'Sign-in', sensitivity: 20 },
};

export interface TestTemplate {
  name: string;
  description: string;
  reason: string;
  /** Comments for the skeleton: set up, do, check. */
  steps: [string, string, string];
}

export interface FinancialControl {
  name: string;
  /** Lower-case form for use inside a sentence. */
  phrase: string;
  requirement: string;
  severity: Severity;
  /** Operations where the control is expected. It is never asked for anywhere else. */
  appliesTo: FinancialOperation[];
  /** A called function with a name like this enforces the control. */
  call: RegExp;
  /** A condition like this enforces the control. */
  guard: RegExp;
  /** A bare mention, which is not proof of anything. */
  mention: RegExp;
  recommendation: string;
  /** Words in a test name that show the test is about this control. */
  test: RegExp;
  tests: TestTemplate[];
}

const PARTY = '(?:beneficiar|recipient|payee|merchant|vpa|upi_id|receiver)';
const MOVES_MONEY: FinancialOperation[] = ['payment_initiation', 'payment_confirmation', 'collect_request', 'qr_payment'];

export const CONTROLS: Record<ControlId, FinancialControl> = {
  explicit_confirmation: {
    name: 'Explicit user confirmation', phrase: 'explicit user confirmation', severity: 'high',
    requirement: 'Money only moves after the user has explicitly approved this payment.',
    appliesTo: ['payment_confirmation', 'collect_request', 'qr_payment'],
    call: /(?:require|verify|check|ensure|assert|has|is|validate|request|ask)_?\w*(?:confirm|consent|approv)|(?:user|payer)_(?:confirm|consent|approv)/i,
    guard: /\b\w*(?:confirmed|confirmation|consent|approved|user_ok)\w*\b(?!\s*[!=]=\s*["'])/i,
    mention: /confirmed|consent|approved/i,
    recommendation: 'Require an approval that belongs to this payment, and check it on the server just before the money moves.',
    test: /confirm|consent|approv|unapproved/i,
    tests: [
      { name: 'test_payment_without_user_consent_rejected', description: 'A payment that the user has not approved does not go through.', reason: 'Without this check, a tricked user or a direct API call can move money without approval.', steps: ['Create a payment that is waiting for approval', 'Try to complete it without an approval', 'The call is refused and the balance does not change'] },
      { name: 'test_approval_is_tied_to_one_payment', description: 'An approval for one payment cannot be used for another.', reason: 'An approval that is not tied to a payment can be reused by an attacker.', steps: ['Approve payment A and create payment B', 'Use the approval of A on B', 'Payment B is refused'] },
    ],
  },
  recipient_validation: {
    name: 'Recipient validation', phrase: 'recipient validation', severity: 'high',
    requirement: 'The recipient is checked against a trusted record before the payment runs.',
    appliesTo: [...MOVES_MONEY, 'beneficiary_change'],
    call: new RegExp(`(?:verify|validate|resolve|lookup|look_up|check|confirm|ensure|fetch_verified)_?\\w*${PARTY}|${PARTY}\\w*_(?:verified|valid|exists)`, 'i'),
    guard: new RegExp(`${PARTY}\\w*\\)?\\s*(?:!=|==|not in|in|is)\\s|(?:!=|==|\\bin)\\s*(?:\\w+\\.)*\\w*${PARTY}|^not \\w*${PARTY}\\w*$`, 'i'),
    mention: new RegExp(PARTY, 'i'),
    recommendation: 'Resolve the recipient from the payment network or a verified record, and stop if it does not match what the user was shown.',
    test: /recipient|payee|beneficiar|merchant|vpa/i,
    tests: [
      { name: 'test_unverified_recipient_rejected', description: 'A payment to a recipient that cannot be verified is refused.', reason: 'An impersonator relies on the app paying an address that nobody checked.', steps: ['Create a payment to an address that is not verified', 'Try to complete it', 'The call is refused and nothing is sent'] },
      { name: 'test_changed_recipient_detected', description: 'A payment stops if the recipient changes after the user has seen it.', reason: 'Swapping the destination between review and payment is a common way to divert money.', steps: ['Create a payment, then change the registered name behind the address', 'Try to complete it', 'The call is refused because the recipient changed'] },
    ],
  },
  recipient_display: {
    name: 'Recipient and amount shown first', phrase: 'a step that shows the recipient and amount', severity: 'medium',
    requirement: 'The user sees who will be paid, and how much, before approving.',
    appliesTo: ['payment_confirmation', 'collect_request', 'qr_payment'],
    call: /(?:payment|collect|transaction|qr|transfer)_?(?:summary|preview|details)|(?:show|display|render|present|preview)_\w*(?:payment|payee|recipient|beneficiary|request|merchant)/i,
    guard: /summary_(?:shown|seen)|displayed|reviewed/i,
    mention: /summary|preview|payee_name|display/i,
    recommendation: 'Return the verified recipient name and the amount in a separate step, and have the approval refer to that step.',
    test: /display|summary|shown|preview/i,
    tests: [
      { name: 'test_recipient_details_displayed_before_payment', description: 'The review step returns the verified recipient name and the exact amount.', reason: 'Users can only spot a scam if the app shows them the real recipient.', steps: ['Create a payment', 'Read the review step', 'It shows the verified name and the amount that will be charged'] },
    ],
  },
  destination_integrity: {
    name: 'Payment destination cannot change silently', phrase: 'a check that the QR destination is genuine', severity: 'medium',
    requirement: 'The destination read from a QR code is checked, and cannot change before the payment.',
    appliesTo: ['qr_payment'],
    call: /(?:verify|validate|check)_?\w*(?:signature|qr|checksum|payload)/i,
    guard: /signature|checksum|(?:expected|intended)_(?:payee|merchant|vpa)/i,
    mention: /signature|checksum/i,
    recommendation: 'Check the QR signature, or compare the destination with the merchant the user meant to pay.',
    test: /destination|signature|tamper/i,
    tests: [
      { name: 'test_modified_payment_destination_detected', description: 'A QR code with a changed destination is refused.', reason: 'Fraudsters stick their own QR code over a genuine one.', steps: ['Take a valid QR code and change its destination', 'Try to pay with it', 'The call is refused before any payment is created'] },
    ],
  },
  amount_validation: {
    name: 'Amount validation', phrase: 'amount validation', severity: 'high',
    requirement: 'The server checks the amount. It is positive, within range, and the one the user approved.',
    appliesTo: [...MOVES_MONEY, 'refund'],
    call: /(?:validate|verify|check|ensure)_?\w*amount/i,
    guard: /\bamount\w*\b\s*(?:<=?|>=?|!=)|(?:<=?|>=?|!=)\s*(?:\w+\.)?amount\w*|\w*amount\w*\s*(?:<=?|>=?|!=)/i,
    mention: /amount/i,
    recommendation: 'Check the amount on the server for sign, range and match with the approved amount.',
    test: /amount|zero|negative|exceed/i,
    tests: [
      { name: 'test_invalid_payment_amount_rejected', description: 'Zero, negative and out-of-range amounts are refused.', reason: 'A negative or altered amount can credit an attacker or drain an account.', steps: ['Prepare zero, negative and very large amounts', 'Try each one', 'Every call is refused and no payment is created'] },
    ],
  },
  transaction_limit: {
    name: 'Transaction limits', phrase: 'a transaction limit', severity: 'medium',
    requirement: 'Per-payment and per-user limits are enforced on the server.',
    appliesTo: ['payment_initiation', 'collect_request', 'qr_payment'],
    call: /(?:check|enforce|validate|within|exceeds?|apply)_?\w*limit/i,
    guard: /limit|max_amount|daily_total/i,
    mention: /limit|max_amount/i,
    recommendation: 'Enforce the limit on the server, counting payments that are still in progress.',
    test: /limit|exceed|maximum/i,
    tests: [
      { name: 'test_payment_over_user_limit_rejected', description: 'A payment that takes the user over their limit is refused.', reason: 'Limits cap the loss when an account is taken over.', steps: ['Give the user a daily limit and use most of it', 'Try a payment that goes over it', 'The call is refused and the total does not change'] },
    ],
  },
  idempotency: {
    name: 'Duplicate request prevention', phrase: 'duplicate request prevention', severity: 'high',
    requirement: 'Sending the same request twice creates one payment, not two.',
    appliesTo: ['payment_initiation', 'collect_request', 'qr_payment', 'refund'],
    call: /idempot|dedup|(?:find|get|check|reject|is)_?\w*(?:duplicate|existing|by_request_id|by_reference)/i,
    guard: /idempot|duplicate|existing|already|request_id|reference_id|\b(?:request|reference)_\w+\s+in\b/i,
    mention: /idempot|request_id|reference_id|duplicate/i,
    recommendation: 'Accept a unique request ID, store it with the payment, and return the first result when it is seen again.',
    test: /duplicate|repeat|idempot|replay|twice/i,
    tests: [
      { name: 'test_duplicate_transaction_rejected', description: 'The same request sent twice creates one payment.', reason: 'Phones retry on weak networks, and each retry could charge the user again.', steps: ['Send a request with a fixed request ID', 'Send exactly the same request again', 'Only one payment exists and both replies refer to it'] },
      { name: 'test_transaction_idempotency', description: 'Requests that arrive at the same moment still create one payment.', reason: 'A check that is not atomic can be beaten by two requests at once.', steps: ['Prepare two identical requests', 'Run them at the same time', 'One payment is stored and the user is charged once'] },
    ],
  },
  payment_state: {
    name: 'Payment state check', phrase: 'a payment state check', severity: 'high',
    requirement: 'Only a payment in the right state can be completed, so a confirmation cannot be replayed.',
    appliesTo: ['payment_confirmation', 'refund', 'collect_request'],
    call: /(?:check|validate|ensure|assert|require)_?\w*(?:state|status|pending)/i,
    guard: /\b(?:status|state)\b/i,
    mention: /status|state/i,
    recommendation: 'Move the payment from waiting to settled in one atomic step, and refuse any other starting state.',
    test: /state|status|replay|twice|already|repeat/i,
    tests: [
      { name: 'test_repeated_payment_request_handled_safely', description: 'Completing a settled payment again does nothing.', reason: 'A captured confirmation could otherwise be replayed to pay twice.', steps: ['Complete a payment', 'Complete it again', 'The second call is refused and the money moved once'] },
    ],
  },
  request_warning: {
    name: 'Warning for unexpected requests', phrase: 'a warning for unexpected requests', severity: 'medium',
    requirement: 'A request from an unknown sender is clearly marked as money going out.',
    appliesTo: ['collect_request'],
    call: /(?:warn|flag|is_(?:known|trusted|unexpected|new|suspicious))\w*(?:request|sender|payee|merchant|contact|collect)?/i,
    guard: /known|trusted|unexpected|first_time|suspicious|expired|expires/i,
    mention: /warn|known|trusted/i,
    recommendation: 'Tell the user that approving will send money, and add a warning when they have never paid this sender.',
    test: /warn|unknown|unexpected|flag/i,
    tests: [
      { name: 'test_unexpected_collect_request_is_flagged', description: 'A request from an unknown sender carries a warning.', reason: 'Fake collect requests work because they look like incoming money.', steps: ['Create a request from a sender the user has never paid', 'Read the request as the app would show it', 'It has a warning and says that money will leave the account'] },
    ],
  },
  actor_authorisation: {
    name: 'Ownership check', phrase: 'an ownership check', severity: 'medium',
    requirement: 'The person making the call is allowed to act on this payment.',
    appliesTo: ['payment_confirmation', 'collect_request', 'refund', 'beneficiary_change'],
    call: /(?:require|check|has|verify|ensure)_?\w*(?:permission|role|owner|access|authori[sz])/i,
    guard: /(?:user|owner|payer|account)_id\b|\.(?:owner|payer|role)\b|permission|is_admin/i,
    mention: /permission|owner|role/i,
    recommendation: 'Compare the signed-in user with the owner of the payment on the server.',
    test: /other_user|another_user|owner|permission|unauthori[sz]ed/i,
    tests: [
      { name: 'test_other_user_cannot_act_on_payment', description: 'One user cannot complete or refund a payment that belongs to another.', reason: 'Payment IDs leak, and an ID alone should not be enough to move money.', steps: ['Create a payment for user A', 'Act on it as user B', 'The call is refused'] },
    ],
  },
  step_up_verification: {
    name: 'Identity check before the change', phrase: 'an identity check', severity: 'high',
    requirement: 'A sensitive account change needs fresh proof of identity, such as the current password, an OTP or a PIN.',
    appliesTo: ['credential_reset', 'authentication', 'beneficiary_change'],
    call: /(?:verify|check|validate|require|consume)_?\w*(?:otp|pin|password|passcode|code|mfa|2fa|biometric|credential|identity|step_up|token)/i,
    guard: /\b\w*(?:otp|pin|passcode|mfa|verified|token)\w*\b/i,
    mention: /otp|mpin|passcode|mfa/i,
    recommendation: 'Verify an OTP, the current password or a PIN on the server before making the change.',
    test: /otp|pin|passcode|current_password|verif|without/i,
    tests: [
      { name: 'test_sensitive_change_without_identity_check_rejected', description: 'The change is refused without a valid OTP, PIN or current password.', reason: 'After a SIM swap or a stolen session, this is the last check before the attacker owns the account.', steps: ['Sign in as a user with a known password', 'Try the change without proof of identity', 'The call is refused and the old password still works'] },
    ],
  },
  session_invalidation: {
    name: 'Other sessions signed out', phrase: 'a step that signs out other sessions', severity: 'low',
    requirement: 'Changing a password or PIN ends the sessions that existed before.',
    appliesTo: ['credential_reset'],
    call: /(?:revoke|invalidate|clear|end|expire|terminate)_?\w*(?:session|token)/i,
    guard: /session_version|token_version/i,
    mention: /session/i,
    recommendation: 'End all other sessions once the change succeeds.',
    test: /session|revoke|signed_out/i,
    tests: [
      { name: 'test_old_sessions_end_after_credential_change', description: 'A session opened before the change stops working.', reason: 'An attacker who is already signed in would otherwise keep access.', steps: ['Open a session', 'Change the password', 'The old session is refused'] },
    ],
  },
};

export const THREATS: FinancialThreat[] = [
  {
    id: 'duplicate_replay', threatName: 'Duplicate payment and replay', threatCategory: 'Duplicate Transaction and Replay Abuse', priority: 1,
    description: 'The same payment runs more than once, through a retry or a replayed request.',
    abuseScenario: 'Someone resends a captured request, or a phone retries on a weak network, and the user is charged twice.',
    financialOperations: [...MOVES_MONEY, 'refund'], controls: ['idempotency', 'payment_state'],
  },
  {
    id: 'recipient_impersonation', threatName: 'Recipient impersonation', threatCategory: 'Recipient Impersonation', priority: 1,
    description: 'Money goes to someone who is pretending to be a person or shop the user trusts.',
    abuseScenario: 'A fraudster registers an address that looks like a known shop. The app pays it without checking who is behind it.',
    financialOperations: [...MOVES_MONEY, 'beneficiary_change'], controls: ['recipient_validation', 'recipient_display'],
  },
  {
    id: 'limit_authorisation_bypass', threatName: 'Limit and authorisation bypass', threatCategory: 'Transaction Limit and Authorisation Bypass', priority: 1,
    description: 'A payment goes past its limits, or is made by someone who is not allowed to make it.',
    abuseScenario: 'An attacker calls the API directly with an altered amount or another user\'s payment ID, and only the app screen would have stopped them.',
    financialOperations: [...MOVES_MONEY, 'refund'], controls: ['amount_validation', 'transaction_limit', 'actor_authorisation'],
  },
  {
    id: 'fake_collect_request', threatName: 'Fake UPI collect request', threatCategory: 'Fake UPI Collect Request', priority: 2,
    description: 'A request to pay is dressed up as money coming in.',
    abuseScenario: 'A buyer says they are sending a refund, but sends a collect request. The user approves it and loses the money.',
    financialOperations: ['collect_request'], controls: ['explicit_confirmation', 'request_warning', 'recipient_display', 'amount_validation'],
  },
  {
    id: 'qr_manipulation', threatName: 'QR code manipulation', threatCategory: 'QR Code Payment Manipulation', priority: 2,
    description: 'A swapped QR code sends the payment to someone else.',
    abuseScenario: 'A sticker with another QR code covers the one at the till. The app pays the new address without showing who it belongs to.',
    financialOperations: ['qr_payment'], controls: ['destination_integrity', 'recipient_validation', 'recipient_display', 'explicit_confirmation'],
  },
  {
    id: 'account_takeover', threatName: 'Account takeover', threatCategory: 'SIM-Swap and Account Takeover Risks', priority: 3,
    description: 'Someone who controls the user\'s phone number or session takes over the account.',
    abuseScenario: 'After a SIM swap or on an unlocked phone, an attacker sets a new password and empties the account.',
    financialOperations: ['credential_reset', 'authentication', 'beneficiary_change'], controls: ['step_up_verification', 'session_invalidation'],
  },
  {
    id: 'social_engineering', threatName: 'Manipulated payment approval', threatCategory: 'Social Engineering and Manipulated Payment Workflows', priority: 3,
    description: 'The user is talked into approving a payment they did not mean to make.',
    abuseScenario: 'A caller claiming to be from the bank guides the user through a payment. Nothing in the app makes them stop and check.',
    financialOperations: ['payment_confirmation', 'collect_request', 'qr_payment'], controls: ['explicit_confirmation', 'recipient_display'],
  },
];

export const threatById = (id: string) => THREATS.find((threat) => threat.id === id);
