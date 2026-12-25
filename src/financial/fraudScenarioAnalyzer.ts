import type { ChangeSet } from '../analysis/changes';
import { type CodeGraph, isTestFile, reachableFrom } from '../analysis/python/graph';
import type { FunctionFact } from '../analysis/python/parser';
import type { ControlId, ControlStatus, Evidence, FinancialAnalysis, FinancialOperation } from '../shared/types';
import { CONTROLS, OPERATIONS } from './financialThreatKnowledgeBase';

/** Works out which financial operations a PR touches, and how well each control is enforced on them. */

export type Operation = FinancialAnalysis['operations'][number];

const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const last = (name: string) => name.split('.').pop()!;
const findFn = (graph: CodeGraph, file: string, name: string) => graph.modules.get(file)?.functions.find((fn) => fn.qualname === name);

/** Functions that only read or format. They cannot move money or change an account. */
const READS = /^(?:get|list|find|fetch|format|render|show|display|is|has|count|describe|load|read|parse|decode|to|build|calculate|compute|preview|send_otp|hash|log|notify)(?:_|$)|_(?:status|summary|details|preview|history|total|label|message|receipt|statement)$/;
const PAYMENT_WORDS = ['payment', 'pay', 'upi', 'transaction', 'txn', 'transfer', 'remit', 'imps', 'neft', 'payout', 'checkout'];
const MONEY = /\b(?:amount\w*|balance|payee\w*|vpa|paise|pence|currency|debit|credit)\b/;

export function classifyOperation(file: string, fn: FunctionFact): { operation: FinancialOperation; reason: string } | null {
  if (isTestFile(file) || READS.test(fn.name)) return null;
  const own = new Set(words(fn.name));
  const where = new Set([...own, ...words(file.replace(/\.py$/, '')), ...words(fn.className ?? '')]);
  const has = (set: Set<string>, ...list: string[]) => list.find((word) => set.has(word));
  // A name such as "transfer" alone could be about files, so money has to appear as well.
  const money = MONEY.test([...fn.names, ...fn.params].join(' ')) || PAYMENT_WORDS.some((word) => word !== 'transfer' && where.has(word)) || fn.names.some((name) => words(name).some((word) => word === 'payment' || word === 'refund'));
  const because = (word: string) => `its name or module mentions "${word}"`;

  const secret = has(own, 'password', 'pin', 'mpin', 'passcode', 'credential', 'credentials', 'mobile', 'phone', 'email');
  if (secret && has(own, 'reset', 'change', 'set', 'update', 'replace')) return { operation: 'credential_reset', reason: because(secret) };
  const signIn = has(own, 'login', 'signin', 'authenticate');
  if (signIn) return { operation: 'authentication', reason: because(signIn) };
  const party = has(own, 'beneficiary', 'payee', 'recipient');
  if (party && has(own, 'add', 'update', 'change', 'register', 'replace', 'save', 'edit')) return { operation: 'beneficiary_change', reason: because(party) };
  if (!money) return null;
  if (has(own, 'refund', 'reverse', 'chargeback')) return { operation: 'refund', reason: because('refund') };
  // Checks and helpers support an operation. They are not one themselves.
  if (has(own, 'validate', 'verify', 'check', 'ensure', 'enforce', 'require', 'assert')) return null;
  if (own.has('collect') || (where.has('collect') && has(own, 'approve', 'accept', 'process', 'pay', 'settle', 'request'))) return { operation: 'collect_request', reason: because('collect') };
  if (own.has('qr') || (where.has('qr') && has(own, 'pay', 'scan', 'process', 'checkout'))) return { operation: 'qr_payment', reason: because('qr') };
  const settle = has(own, 'confirm', 'settle', 'execute', 'capture', 'complete', 'finalise', 'finalize', 'authorise', 'authorize', 'approve');
  if (settle && PAYMENT_WORDS.some((word) => where.has(word))) return { operation: 'payment_confirmation', reason: because(settle) };
  const start = has(own, ...PAYMENT_WORDS);
  if (start) return { operation: 'payment_initiation', reason: because(start) };
  return null;
}

export function findOperations(graph: CodeGraph, changes: ChangeSet): Operation[] {
  const found = new Map<string, Operation>();
  const add = (file: string, fn: FunctionFact, via: string | null) => {
    const match = classifyOperation(file, fn);
    if (!match || found.has(`${file}:${fn.qualname}`)) return;
    found.set(`${file}:${fn.qualname}`, {
      operation: match.operation, label: OPERATIONS[match.operation].label, file, function: fn.qualname, line: fn.startLine,
      reason: via ? `It uses ${via}, which this PR changes` : `Changed by this PR, and ${match.reason}`,
    });
  };
  const changed = changes.symbols.filter((symbol) => symbol.kind === 'function' && symbol.change !== 'removed' && !isTestFile(symbol.file));
  for (const symbol of changed) {
    const fn = findFn(graph, symbol.file, symbol.name);
    if (fn) add(symbol.file, fn, null);
  }
  // A changed check matters to every operation that relies on it.
  for (const symbol of changed) {
    if (!Object.values(CONTROLS).some((control) => control.call.test(last(symbol.name)))) continue;
    let frontier = [{ file: symbol.file, symbol: symbol.name }];
    const seen = new Set<string>();
    for (let depth = 0; depth < 3; depth++) {
      const next: typeof frontier = [];
      for (const call of graph.calls) {
        if (call.kind !== 'call' || !call.fromFunction || isTestFile(call.fromFile)) continue;
        if (!frontier.some((at) => at.file === call.toFile && at.symbol === call.toSymbol)) continue;
        const key = `${call.fromFile}:${call.fromFunction}`;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ file: call.fromFile, symbol: call.fromFunction });
        const fn = findFn(graph, call.fromFile, call.fromFunction);
        if (fn) add(call.fromFile, fn, symbol.name);
      }
      frontier = next;
    }
  }
  return [...found.values()];
}

interface Hit { evidence: Evidence; strong: boolean }

/** Looks for a control inside one function body. */
function hitsIn(file: string, fn: FunctionFact, controlId: ControlId): Hit[] {
  const control = CONTROLS[controlId];
  const hits: Hit[] = [];
  for (const call of fn.calls) {
    if (!control.call.test(last(call.callee))) continue;
    hits.push({ strong: true, evidence: { file, line: call.line, snippet: `${call.callee}(...)`, note: `Called in ${fn.qualname}` } });
  }
  for (const guard of fn.guards) {
    if (!control.guard.test(guard.text)) continue;
    hits.push({ strong: true, evidence: { file, line: guard.line, snippet: `if ${guard.text}`, note: `Condition in ${fn.qualname}` } });
  }
  if (!hits.length) {
    const name = [...fn.params, ...fn.names].find((item) => control.mention.test(item));
    if (name) hits.push({ strong: false, evidence: { file, line: fn.startLine, snippet: name, note: `Named in ${fn.qualname}, but no check uses it` } });
  }
  return hits;
}

export interface ControlReading {
  status: ControlStatus;
  evidence: Evidence[];
  note: string;
}

/** Reads one control for one operation: its own code, what it calls, then whether every caller enforces it. */
export function readControl(graph: CodeGraph, changes: ChangeSet, operation: Operation, controlId: ControlId): ControlReading {
  const control = CONTROLS[controlId];
  const inside = (file: string, name: string, depth: number): Hit[] =>
    [...reachableFrom(graph, [{ file, symbol: name }], depth).values()].flatMap((at) => {
      const fn = findFn(graph, at.file, at.symbol);
      return fn ? hitsIn(at.file, fn, controlId) : [];
    });
  const upstream = (file: string, name: string, depth: number, seen: Set<string>): { all: boolean; some: boolean; evidence: Evidence[] } => {
    const callers = new Map<string, { file: string; name: string }>();
    for (const call of graph.calls) {
      if (call.toFile !== file || call.toSymbol !== name || !call.fromFunction || isTestFile(call.fromFile)) continue;
      callers.set(`${call.fromFile}:${call.fromFunction}`, { file: call.fromFile, name: call.fromFunction });
    }
    const results = [...callers].filter(([key]) => !seen.has(key)).map(([key, caller]) => {
      seen.add(key);
      const strong = inside(caller.file, caller.name, 2).filter((hit) => hit.strong);
      if (strong.length) return { all: true, some: true, evidence: strong.map((hit) => hit.evidence) };
      return depth > 1 ? upstream(caller.file, caller.name, depth - 1, seen) : { all: false, some: false, evidence: [] };
    });
    return { all: results.length > 0 && results.every((item) => item.all), some: results.some((item) => item.some), evidence: results.flatMap((item) => item.evidence) };
  };

  // Consent that the code grants to itself is not consent, whatever the callee checks.
  if (controlId === 'explicit_confirmation') {
    const fn = findFn(graph, operation.file, operation.function);
    const forced = fn?.calls.filter((call) => call.trueKeywords.some((name) => /confirm|consent|approv|authori[sz]/i.test(name))) ?? [];
    const asks = fn ? hitsIn(operation.file, fn, controlId).some((hit) => hit.strong && hit.evidence.snippet.startsWith('if ')) : false;
    if (forced.length && !asks) {
      return {
        status: 'weakened', note: `${operation.function} passes the approval as a fixed True, so the user is never asked.`,
        evidence: forced.map((call) => ({ file: operation.file, line: call.line, snippet: `${call.callee}(..., ${call.trueKeywords.map((name) => `${name}=True`).join(', ')})`, note: 'Approval is hardcoded' })),
      };
    }
  }

  const own = inside(operation.file, operation.function, 3);
  const strong = own.filter((hit) => hit.strong);
  if (strong.length) return { status: 'found', evidence: strong.slice(0, 3).map((hit) => hit.evidence), note: `Enforced on the path through ${operation.function}.` };
  const above = upstream(operation.file, operation.function, 2, new Set());

  // Was it there before? Only the changed functions themselves are compared.
  const removed = changes.symbols.filter((symbol) => symbol.kind === 'function' && symbol.change === 'modified').flatMap((symbol) => {
    const relevant = symbol.file === operation.file && symbol.name === operation.function || control.call.test(last(symbol.name));
    const old = changes.before.get(`${symbol.file}:${symbol.name}`);
    return relevant && old ? hitsIn(symbol.file, old, controlId).filter((hit) => hit.strong) : [];
  });
  if (removed.length && above.all) {
    return { status: 'partial', evidence: above.evidence.slice(0, 3), note: `This PR removes it from ${operation.function}. Every caller that Ridian could read still enforces it, but a new caller would have no protection.` };
  }
  if (removed.length) {
    return {
      status: 'weakened',
      evidence: removed.slice(0, 3).map(({ evidence }) => ({ ...evidence, line: null, note: `Removed by this PR, was line ${evidence.line}` })),
      note: above.some
        ? `This PR removes it from ${operation.function}. Some callers still check, but not all.`
        : `This PR removes it from ${operation.function}, and nothing Ridian read on the way in or out replaces it.`,
    };
  }
  if (above.all) return { status: 'found', evidence: above.evidence.slice(0, 3), note: `Every caller of ${operation.function} that Ridian could read enforces it.` };
  // A QR scan or a request may only prepare a payment that another function finishes.
  if (controlId === 'explicit_confirmation' || controlId === 'recipient_display') {
    const reach = reachableFrom(graph, [{ file: operation.file, symbol: operation.function }], 3);
    const finishers = [...graph.modules].flatMap(([file, facts]) => facts.functions.filter((fn) => classifyOperation(file, fn)?.operation === 'payment_confirmation').map((fn) => ({ file, fn })));
    if (finishers.length && !finishers.some(({ file, fn }) => reach.has(`${file}:${fn.qualname}`))) {
      const later = finishers.map(({ file, fn }) => inside(file, fn.qualname, 2).filter((hit) => hit.strong).map((hit) => hit.evidence));
      if (later.every((hits) => hits.length)) {
        return { status: 'found', evidence: later.flat().slice(0, 3), note: `${operation.function} only prepares the payment. ${finishers.map(({ fn }) => fn.qualname).join(' and ')} finishes it, and enforces this.` };
      }
    }
  }
  if (above.some) return { status: 'partial', evidence: above.evidence.slice(0, 3), note: `Some callers of ${operation.function} enforce it, but not all of them.` };
  if (own.length) return { status: 'partial', evidence: own.slice(0, 2).map((hit) => hit.evidence), note: 'The code mentions it, but no check that Ridian could read depends on it.' };
  return {
    status: 'missing', note: `No sign of it in ${operation.function}, the code it calls, or its callers. It may be enforced outside this repository.`,
    evidence: [{ file: operation.file, line: operation.line, snippet: `def ${last(operation.function)}(...)`, note: 'Ridian read this function, the code it calls and its callers' }],
  };
}
