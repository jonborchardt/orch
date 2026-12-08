/**
 * Best-effort secret scrub for text orch captured (check logs, saved CI logs, Claude child
 * output) and for every mail it sends (decision 2026-12-07-scrub-captured-output). Pure: each
 * credential-shaped match becomes `[REDACTED]`, the surrounding text (and any JSON) stays valid.
 * It labels nothing and blocks nothing; nothing decides from its result. Patterns are written
 * from the public token formats, kept linear (no nested quantifiers).
 */

export const REDACTED = '[REDACTED]';

/** A credential-looking name: api key, secret, password, passphrase, tokens, private key, credential. */
const NAME =
  '(?:api[_-]?key|secret|password|passphrase|(?:access|refresh|auth)[_-]?token|private[_-]?key|credential)[A-Za-z0-9_-]*';

const WHOLE: readonly RegExp[] = [
  // PEM private key: the whole block, or from BEGIN to the end of the text when END is missing.
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[\s\S]*$)/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g,
  /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
];

// The value after an auth scheme: 8+ token characters with at least one digit or symbol.
const SCHEME =
  /\b(Bearer|Basic|Token)(\s+)(?=[A-Za-z0-9._~+/=-]*[0-9+/=_.-])[A-Za-z0-9._~+/=-]{8,}(?![A-Za-z0-9._~+/=-])/gi;
// `name=value` (value up to whitespace, &, comma, semicolon, or a quote) and `"name": "value"`.
// A prefix such as `MY_` or `--` stays outside the match, so it needs no pattern of its own.
const ASSIGN = new RegExp(`(${NAME})=(?!\\[REDACTED\\])[^\\s&,;"']{6,}`, 'gi');
const QUOTED = new RegExp(
  `("[A-Za-z0-9_.-]*?${NAME}"\\s*:\\s*")(?!\\[REDACTED\\]")(?:[^"\\\\]|\\\\.){6,}(?=")`,
  'gi',
);

export function scrub(text: string): string {
  let out = text;
  for (const re of WHOLE) out = out.replace(re, REDACTED);
  return out
    .replace(SCHEME, (_m, word: string, space: string) => `${word}${space}${REDACTED}`)
    .replace(ASSIGN, (_m, name: string) => `${name}=${REDACTED}`)
    .replace(QUOTED, (_m, head: string) => `${head}${REDACTED}`);
}
