/**
 * Best-effort secret scrub for text orch captured (check logs, saved CI logs, Claude child
 * output) and for every mail it sends (decision 2026-12-07-scrub-captured-output). Pure: each
 * credential-shaped match becomes `[REDACTED]`, the surrounding text (and any JSON) stays valid.
 * It labels nothing and blocks nothing; nothing decides from its result. Patterns are written
 * from the public token formats, kept linear (no nested quantifiers).
 */

const REDACTED = '[REDACTED]';

/** A credential-looking name: api key, secret, password, passphrase, tokens, private key, credential. */
const NAME =
  /api[_-]?key|secret|password|passphrase|(?:access|refresh|auth)[_-]?token|private[_-]?key|credential/i;

const WHOLE: readonly RegExp[] = [
  // PEM private key: the whole block, or from BEGIN to the end of the text when END is missing.
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[\s\S]*$)/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /(?<![A-Za-z0-9-])xox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g,
  /(?<![A-Za-z0-9_-])AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
];

// The value after an auth scheme: 8+ token characters with at least one digit or symbol, or,
// after `Basic`, an all-letter run whose length is a multiple of 4 (base64). Checked in the
// replacer, so the pattern takes each run once.
const SCHEME = /\b(Bearer|Basic|Token)(\s+)([A-Za-z0-9._~+/=-]{8,})(?![A-Za-z0-9._~+/=-])/gi;
const isSchemeValue = (word: string, value: string): boolean =>
  /[0-9+/=_.-]/.test(value) || (word.toLowerCase() === 'basic' && value.length % 4 === 0);
// `name=value` (also `name = value`, `name="value"`, `name='value'`; a bare value runs up to
// whitespace, &, comma, semicolon, or a quote) and `"name": "value"`. The name is a whole
// identifier, taken once through a lookahead and back-reference (an atomic group), and the
// credential word is tested in the replacer, so a long run of name characters cannot backtrack.
const ASSIGN =
  /(?<![A-Za-z0-9_-])(?=([A-Za-z0-9_-]+))\1([ \t]*=[ \t]*)(?:"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'|([^\s&,;"']+))/g;
const QUOTED = /"([^"\n]*)"(\s*:\s*)"((?:[^"\\\n]|\\.)*)"/g;

const isSecret = (name: string, value: string): boolean =>
  NAME.test(name) && value.length >= 6 && value !== REDACTED;

export function scrub(text: string): string {
  let out = text;
  for (const re of WHOLE) out = out.replace(re, REDACTED);
  return out
    .replace(SCHEME, (m, word: string, space: string, value: string) =>
      isSchemeValue(word, value) ? `${word}${space}${REDACTED}` : m,
    )
    .replace(
      ASSIGN,
      (m, name: string, eq: string, dq?: string, sq?: string, bare?: string): string => {
        const value = dq ?? sq ?? bare ?? '';
        if (!isSecret(name, value)) return m;
        const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
        return `${name}${eq}${quote}${REDACTED}${quote}`;
      },
    )
    .replace(QUOTED, (m, name: string, sep: string, value: string) =>
      isSecret(name, value) ? `"${name}"${sep}"${REDACTED}"` : m,
    );
}
