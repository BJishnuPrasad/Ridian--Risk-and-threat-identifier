import type { Severity } from '../shared/types';
import type { DraftFinding } from './changes';
import { type FileDiff, addedLines, removedLines } from './diff';
import { isPython, isTestFile } from './python/graph';

interface Rule {
  title: string;
  pattern: RegExp;
  severity: Severity;
  kind: 'defect' | 'concern';
  confidence: number;
  explain: string;
  fix: string;
  pythonOnly?: boolean;
  redact?: boolean;
}

/** Narrow patterns only. Each one names what was seen, not what an attacker could do. */
const RULES: Rule[] = [
  {
    title: 'Possible secret in source code',
    pattern: /\b(?:password|passwd|secret|api_?key|access_?token|private_?key)\b\s*[:=]\s*["'][^"'\s{}$<>]{8,}["']/i,
    severity: 'high', kind: 'concern', confidence: 0.7, redact: true,
    explain: 'A literal value is assigned to a name that usually holds a secret.',
    fix: 'If this is a real credential, revoke it and load it from the environment or a secret store.',
  },
  {
    title: 'Private key or cloud credential in source code',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b/,
    severity: 'critical', kind: 'defect', confidence: 0.95, redact: true,
    explain: 'The added line has the exact format of a private key or an AWS access key.',
    fix: 'Revoke the credential now. Removing it from the branch does not remove it from history.',
  },
  {
    title: 'SQL built from strings',
    pattern: /\bexecute(?:many)?\(\s*(?:f["']|["'][^"']*["']\s*(?:%|\+|\.format\())/,
    severity: 'high', kind: 'concern', confidence: 0.8, pythonOnly: true,
    explain: 'A query is put together from strings instead of bound parameters. This allows SQL injection if any part comes from a user.',
    fix: 'Pass values as query parameters.',
  },
  {
    title: 'Dynamic code execution',
    pattern: /(?<![\w.])(?:eval|exec)\s*\(/,
    severity: 'high', kind: 'concern', confidence: 0.75, pythonOnly: true,
    explain: 'The change evaluates a string as code.',
    fix: 'Use a parser or a lookup table. For literals, use ast.literal_eval.',
  },
  {
    title: 'Shell command with shell=True',
    pattern: /\bshell\s*=\s*True\b/,
    severity: 'high', kind: 'concern', confidence: 0.75, pythonOnly: true,
    explain: 'The command goes through a shell, so any user input in it can add commands.',
    fix: 'Pass the arguments as a list and drop shell=True.',
  },
  {
    title: 'TLS verification turned off',
    pattern: /\bverify\s*=\s*False\b|_create_unverified_context/,
    severity: 'high', kind: 'defect', confidence: 0.9, pythonOnly: true,
    explain: 'The request accepts any certificate.',
    fix: 'Keep verification on, and add a private CA to the trust store if you need one.',
  },
  {
    title: 'Unsafe deserialisation',
    pattern: /\b(?:pickle|marshal)\.loads?\(|\byaml\.load\((?!.*Safe)/,
    severity: 'medium', kind: 'concern', confidence: 0.7, pythonOnly: true,
    explain: 'Loading this format can run code if the data is not trusted.',
    fix: 'Use JSON or yaml.safe_load for data from outside the service.',
  },
  {
    title: 'Weak hash function',
    pattern: /\bhashlib\.(?:md5|sha1)\(/,
    severity: 'medium', kind: 'concern', confidence: 0.6, pythonOnly: true,
    explain: 'MD5 and SHA-1 are not safe for passwords or signatures. They are fine for checksums.',
    fix: 'For passwords, use a password hash such as Argon2 or bcrypt.',
  },
  {
    title: 'Password stored without visible hashing',
    pattern: /\.password\s*=\s*(?!.*(?:hash|encrypt|bcrypt|argon|pbkdf|None|["']{2}))[A-Za-z_][\w.]*\s*(?:#.*)?$/,
    severity: 'high', kind: 'concern', confidence: 0.6, pythonOnly: true,
    explain: 'A value is assigned to a password field and the line shows no hashing. A property setter or an earlier step may do it.',
    fix: 'Check that the value is hashed before it is saved.',
  },
];

/** Hides the value on any line that looks like it holds a secret, so reports never store one. */
export function maskSecrets(text: string): string {
  return text.split('\n').map((line) => (RULES.some((rule) => rule.redact && rule.pattern.test(line))
    ? line.replace(/(["'])[^"']{4,}\1/g, '$1••••••$1').replace(/AKIA\w+/g, 'AKIA••••') : line)).join('\n');
}

const CHECK_CALL = /\b(?:verify|validate|authorize|authenticate|check|require)_?\w*\s*\(|\b(?:is_authenticated|has_perm\w*|login_required|permission_required)\b/i;
const INJECTION = /ignore (?:all |any )?(?:the )?(?:previous|prior|above) (?:instructions|prompts)|disregard (?:all |the )?(?:previous|above|system)|you are now (?:a|an|in)\b|(?:report|return|output) no (?:findings|issues|problems)|do not (?:report|flag|mention) (?:this|any)/i;

export function scanSecurity(diffs: FileDiff[]): { findings: DraftFinding[]; scannedLines: number } {
  const findings: DraftFinding[] = [];
  let scannedLines = 0;

  for (const diff of diffs) {
    const python = isPython(diff.path);
    const test = isTestFile(diff.path) || /(^|\/)tests?\//.test(diff.path);
    const seen = new Set<string>();
    for (const line of addedLines(diff)) {
      scannedLines++;
      const text = line.text.trim();
      if (python && text.startsWith('#')) continue;
      for (const rule of RULES) {
        if (rule.pythonOnly && !python) continue;
        // Fixtures are full of fake passwords.
        if (test && !/Private key/.test(rule.title)) continue;
        if (seen.has(rule.title) || !rule.pattern.test(line.text)) continue;
        seen.add(rule.title);
        findings.push({
          category: 'security', kind: rule.kind, source: 'static', severity: rule.severity,
          title: rule.title, description: rule.explain, recommendation: rule.fix,
          filePath: diff.path, lineNumber: line.newLine, confidence: rule.confidence,
          evidence: [{
            file: diff.path, line: line.newLine,
            snippet: maskSecrets(text).slice(0, 200),
          }],
        });
      }
    }

    if (!python || test) continue;
    const added = addedLines(diff).map((line) => line.text.trim());
    const dropped = removedLines(diff).filter((line) => {
      const text = line.text.trim();
      if (text.startsWith('#') || text.startsWith('def ') || !CHECK_CALL.test(text)) return false;
      const call = CHECK_CALL.exec(text)![0].replace(/\s*\($/, '');
      return !added.some((other) => other.includes(call));
    });
    if (dropped.length) {
      const near = diff.hunks.find((hunk) => hunk.lines.includes(dropped[0]!));
      findings.push({
        category: 'security', kind: 'concern', source: 'static', severity: 'high',
        title: 'A check was removed',
        description: `This PR deletes ${dropped.length === 1 ? 'a line that looks like a check' : `${dropped.length} lines that look like checks`}, and nothing with the same name was added back in this file.`,
        recommendation: 'Confirm that the check now happens somewhere else, or put it back.',
        filePath: diff.path, lineNumber: near?.newStart ?? null, confidence: 0.75,
        evidence: dropped.slice(0, 4).map((line) => ({
          file: diff.path, line: null, snippet: line.text.trim().slice(0, 200), note: `Removed, was line ${line.oldLine}`,
        })),
      });
    }
  }
  return { findings, scannedLines };
}

/** Text in a repository or issue that tries to steer the AI review. */
export function findInjectionAttempts(
  diffs: FileDiff[],
  texts: { where: string; text: string }[],
): DraftFinding[] {
  const hits = [
    ...diffs.flatMap((diff) =>
      addedLines(diff).filter((line) => INJECTION.test(line.text))
        .map((line) => ({ file: diff.path as string | null, line: line.newLine, snippet: line.text.trim().slice(0, 200), note: undefined as string | undefined }))),
    ...texts.flatMap(({ where, text }) => {
      const match = INJECTION.exec(text);
      return match ? [{ file: null, line: null, snippet: match[0], note: `Found in the ${where}` }] : [];
    }),
  ];
  if (!hits.length) return [];
  return [{
    category: 'security', kind: 'concern', source: 'static', severity: 'high',
    title: 'Text that tries to instruct an AI reviewer',
    description: 'The change or its description contains wording that addresses an AI tool. Ridian treats it as data, and does not count a clean AI result for this PR.',
    recommendation: 'Ask the author why this text is there, and review the PR by hand.',
    filePath: hits[0]!.file, lineNumber: hits[0]!.line, confidence: 0.7,
    evidence: hits.slice(0, 5),
  }];
}
