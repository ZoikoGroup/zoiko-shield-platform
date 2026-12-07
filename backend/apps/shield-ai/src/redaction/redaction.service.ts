import { Injectable } from '@nestjs/common';

const SECRET_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  {
    name: 'PRIVATE_KEY',
    pattern:
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { name: 'BEARER_TOKEN', pattern: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi },
  { name: 'AWS_ACCESS_KEY', pattern: /AKIA[0-9A-Z]{16}/g },
  {
    name: 'GITHUB_TOKEN',
    pattern:
      /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/g,
  },
  { name: 'GCP_API_KEY', pattern: /AIza[0-9A-Za-z\-_]{20,}/g },
  {
    name: 'API_SECRET_TOKEN',
    pattern: /sk_(?:live|test)_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9\-_]{20,}/g,
  },
  {
    name: 'GENERIC_SECRET_ASSIGNMENT',
    pattern:
      /(secret|password|api[_-]?key|client[_-]?secret)\s*[:=]\s*['"]?[^\s'"]{6,}/gi,
  },
  {
    name: 'JWT',
    pattern: /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  },
  {
    name: 'EMAIL_PII',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    name: 'US_SSN_PII',
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    name: 'PAYMENT_CARD_PAN',
    pattern: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6011)(?:[ -]?\d{4}){2,3}\b/g,
  },
  {
    name: 'PHONE_NUMBER_PII',
    pattern:
      /(?<!\w)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g,
  },
];

/**
 * Scrubs known secret-shaped patterns out of retrieval content before it
 * ever reaches a model provider (mock or real). Retrieval content already
 * comes from shield-core's own APIs (which never store raw credentials —
 * established discipline: connector secrets are vault references, not
 * values), so this is a defense-in-depth layer, not the only control.
 */
@Injectable()
export class RedactionService {
  redact(text: string): { redacted: string; redactionCount: number } {
    let redacted = text;
    let redactionCount = 0;

    for (const { name, pattern } of SECRET_PATTERNS) {
      redacted = redacted.replace(pattern, () => {
        redactionCount++;
        return `[REDACTED:${name}]`;
      });
    }

    return { redacted, redactionCount };
  }
}
