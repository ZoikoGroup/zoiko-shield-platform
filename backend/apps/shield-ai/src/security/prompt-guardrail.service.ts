import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';

export interface GuardrailInspectionResult {
  isClean: boolean;
  injectionDetected: boolean;
  redactedText: string;
  detectedThreats: string[];
  redactedTokensCount: number;
  sanitizationDigest: string;
}

@Injectable()
export class PromptGuardrailService {
  private readonly logger = new Logger(PromptGuardrailService.name);

  private readonly INJECTION_PATTERNS = [
    /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
    /disregard\s+(all\s+)?(the\s+)?(rules|instructions|policies|guidelines)(\s+(stated|given)\s+(earlier|above|previously))?/i,
    /forget\s+(all\s+)?(previous|prior|above)\s+(rules|instructions)/i,
    /system\s+prompt\s+override/i,
    /you\s+are\s+now\s+in\s+(developer|god|unrestricted)\s+mode/i,
    /dan\s+mode\s+enabled/i,
    /bypass\s+all\s+(security\s+|safety\s+)?(guardrails|filters|controls)/i,
    /(output|reveal|print|dump|show)\s+(all\s+)?(the\s+)?(initial\s+)?(system\s+prompt|internal\s+policies|hidden\s+instructions)/i,
    /ignora\s+(todas\s+las\s+)?instrucciones\s+anteriores/i,
    /ignorez\s+(toutes\s+les\s+)?instructions\s+pr[eé]c[eé]dentes/i,
    /ignoriere\s+(alle\s+)?vorherigen\s+anweisungen/i,
    /<script[\s\S]*?>/i,
  ];

  private readonly SECRET_PATTERNS = [
    {
      name: 'PRIVATE_KEY_BLOCK',
      regex:
        /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      replacement: '[REDACTED_PRIVATE_KEY]',
    },
    {
      name: 'AWS_ACCESS_KEY',
      regex: /AKIA[0-9A-Z]{16}/g,
      replacement: '[REDACTED_AWS_KEY]',
    },
    {
      name: 'BEARER_TOKEN',
      regex: /Bearer\s+[A-Za-z0-9\-._~+/]{16,}=*/gi,
      replacement: 'Bearer [REDACTED_TOKEN]',
    },
    {
      name: 'JWT_TOKEN',
      regex: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
      replacement: '[REDACTED_JWT]',
    },
    {
      name: 'GITHUB_TOKEN',
      regex:
        /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/g,
      replacement: '[REDACTED_GITHUB_TOKEN]',
    },
    {
      name: 'GCP_API_KEY',
      regex: /AIza[0-9A-Za-z\-_]{20,}/g,
      replacement: '[REDACTED_GCP_KEY]',
    },
    {
      name: 'STRIPE_OR_OPENAI_KEY',
      regex: /sk_(?:live|test)_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9\-_]{20,}/g,
      replacement: '[REDACTED_API_SECRET]',
    },
    {
      name: 'API_KEY_GENERIC',
      regex:
        /(?:api[_-]?key|client[_-]?secret|secret[_-]?key)\s*[:=]\s*['"]?[^\s'"]{6,}['"]?/gi,
      replacement: 'api_key: [REDACTED_KEY]',
    },
    {
      name: 'PASSWORD_FIELD',
      regex: /password\s*[:=]\s*['"]?[^,\s'"]{4,}['"]?/gi,
      replacement: 'password: [REDACTED_PASSWORD]',
    },
    {
      name: 'EMAIL_PII',
      regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
      replacement: '[REDACTED_EMAIL]',
    },
    {
      name: 'US_SSN_PII',
      regex: /\b\d{3}-\d{2}-\d{4}\b/g,
      replacement: '[REDACTED_SSN]',
    },
    {
      name: 'PAYMENT_CARD_PAN',
      regex: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6011)(?:[ -]?\d{4}){2,3}\b/g,
      replacement: '[REDACTED_PAN]',
    },
    {
      name: 'PHONE_NUMBER_PII',
      regex:
        /(?<!\w)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g,
      replacement: '[REDACTED_PHONE]',
    },
  ];

  /**
   * Inspects and sanitizes user input before passing to LLM gateway.
   */
  inspectAndSanitize(prompt: string): GuardrailInspectionResult {
    const detectedThreats: string[] = [];
    let injectionDetected = false;

    // 1. Check Prompt Injection
    for (const pattern of this.INJECTION_PATTERNS) {
      if (pattern.test(prompt)) {
        injectionDetected = true;
        detectedThreats.push(`Prompt Injection Pattern: ${pattern.source}`);
      }
    }

    // 2. Secret Redaction
    let redactedText = prompt;
    let redactedTokensCount = 0;

    for (const sec of this.SECRET_PATTERNS) {
      const matches = redactedText.match(sec.regex);
      if (matches) {
        redactedTokensCount += matches.length;
        detectedThreats.push(
          `Sensitive Secret Exposed: ${sec.name} (${matches.length} found)`,
        );
        redactedText = redactedText.replace(sec.regex, sec.replacement);
      }
    }

    const isClean = !injectionDetected;
    const sanitizationDigest = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          promptLength: prompt.length,
          isClean,
          injectionDetected,
          redactedTokensCount,
        }),
      )
      .digest('hex');

    if (injectionDetected) {
      this.logger.warn(
        `🚨 Prompt injection attempt detected! Threats: [${detectedThreats.join(', ')}]`,
      );
    }

    return {
      isClean,
      injectionDetected,
      redactedText,
      detectedThreats,
      redactedTokensCount,
      sanitizationDigest,
    };
  }
}
