export const MAX_PATTERN_LENGTH = 256;
export const MAX_BRACE_EXPANSIONS = 16;

export interface CompiledGlob {
  patterns: readonly string[];
  matches(relativePosixPath: string): boolean;
}

export type CompileGlobResult =
  | { ok: true; value: CompiledGlob }
  | { ok: false; error: string };

function isAsciiLetter(ch: string | undefined): boolean {
  if (ch === undefined) {
    return false;
  }
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
}

function hasWindowsDrivePrefix(pattern: string): boolean {
  return (
    pattern.length >= 2 &&
    pattern[1] === ':' &&
    isAsciiLetter(pattern[0])
  );
}

/**
 * Expands flat `{a,b}` brace groups with an incremental pre-flight Cartesian
 * product bound (`MAX_BRACE_EXPANSIONS = 16`).
 */
function expandBraces(
  pattern: string,
): { ok: true; expanded: string[] } | { ok: false; error: string } {
  const parts: Array<string | string[]> = [];
  let literalStart = 0;
  let inBrace = false;
  let braceStart = -1;
  let totalCombinations = 1;

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '{') {
      if (inBrace) {
        return {
          ok: false,
          error: 'Error: Nested braces are not allowed in glob "pattern".',
        };
      }
      if (i > literalStart) {
        parts.push(pattern.slice(literalStart, i));
      }
      inBrace = true;
      braceStart = i;
    } else if (ch === '}') {
      if (!inBrace) {
        return {
          ok: false,
          error: 'Error: Unmatched "}" in glob "pattern".',
        };
      }
      const inside = pattern.slice(braceStart + 1, i);
      if (!inside.includes(',')) {
        return {
          ok: false,
          error: `Error: Brace group "{${inside}}" must contain at least two comma-separated alternatives.`,
        };
      }
      const alternatives = inside.split(',');
      if (alternatives.some((alt) => alt.length === 0)) {
        return {
          ok: false,
          error: `Error: Empty alternative in brace group "{${inside}}" is not allowed.`,
        };
      }
      totalCombinations *= alternatives.length;
      if (totalCombinations > MAX_BRACE_EXPANSIONS) {
        return {
          ok: false,
          error: `Error: Brace expansion exceeds maximum limit of ${MAX_BRACE_EXPANSIONS} combinations.`,
        };
      }
      parts.push(alternatives);
      inBrace = false;
      literalStart = i + 1;
    }
  }

  if (inBrace) {
    return {
      ok: false,
      error: 'Error: Unmatched "{" in glob "pattern".',
    };
  }

  if (literalStart < pattern.length) {
    parts.push(pattern.slice(literalStart));
  }

  let expanded = [''];
  for (const part of parts) {
    const choices = typeof part === 'string' ? [part] : part;
    const next: string[] = [];
    for (const prefix of expanded) {
      for (const choice of choices) {
        next.push(`${prefix}${choice}`);
      }
    }
    expanded = next;
  }

  return { ok: true, expanded };
}

function normalizeAndValidateExpandedPattern(
  raw: string,
): { ok: true; normalized: string; segments: string[] } | { ok: false; error: string } {
  let normalized = raw.split('\\').join('/');
  if (normalized.trim().length === 0) {
    return {
      ok: false,
      error: 'Error: Expanded glob "pattern" must not be empty or whitespace-only.',
    };
  }

  // Strip a single leading "./" so "./a" works while "././a" and ".//a" fail validation below.
  if (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }

  if (hasWindowsDrivePrefix(normalized)) {
    return {
      ok: false,
      error: 'Error: Windows drive prefixes are not allowed in glob "pattern".',
    };
  }

  if (normalized.length === 0 || normalized.trim().length === 0) {
    return {
      ok: false,
      error: 'Error: Glob "pattern" must not be empty or bare "./".',
    };
  }

  if (normalized.startsWith('/')) {
    return {
      ok: false,
      error: 'Error: Leading "/" is not allowed in glob "pattern".',
    };
  }

  if (normalized.endsWith('/')) {
    return {
      ok: false,
      error: 'Error: Trailing "/" is not allowed in glob "pattern".',
    };
  }

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg.length === 0) {
      return {
        ok: false,
        error: 'Error: Empty path segment "//" is not allowed in glob "pattern".',
      };
    }
    if (seg === '.' || seg === '..') {
      return {
        ok: false,
        error: `Error: Relative segment "${seg}" is not allowed in glob "pattern".`,
      };
    }
  }

  return { ok: true, normalized, segments };
}

/**
 * Two-pointer wildcard matcher within a single path segment (`*` and `?` never cross `/`).
 * Guaranteed polynomial O(|pattern| * |target|) with zero RegExp / backtracking explosion.
 */
export function matchSegment(pattern: string, target: string): boolean {
  let pi = 0;
  let ti = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < target.length) {
    const pc = pattern[pi];
    if (pi < pattern.length && (pc === '?' || pc === target[ti])) {
      pi += 1;
      ti += 1;
    } else if (pi < pattern.length && pc === '*') {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < pattern.length && pattern[pi] === '*') {
    pi += 1;
  }

  return pi === pattern.length;
}

/**
 * Two-pointer segment matcher supporting standalone `**` for 0 or more path segments.
 */
export function matchSegments(
  patternSegs: readonly string[],
  targetSegs: readonly string[],
): boolean {
  let pi = 0;
  let ti = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < targetSegs.length) {
    if (pi < patternSegs.length && patternSegs[pi] === '**') {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (
      pi < patternSegs.length &&
      matchSegment(patternSegs[pi]!, targetSegs[ti]!)
    ) {
      pi += 1;
      ti += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < patternSegs.length && patternSegs[pi] === '**') {
    pi += 1;
  }

  return pi === patternSegs.length;
}

/** Validates and compiles a POSIX glob pattern with zero RegExp usage. */
export function compileGlob(pattern: string): CompileGlobResult {
  if (typeof pattern !== 'string' || pattern.trim().length === 0) {
    return {
      ok: false,
      error: 'Error: "pattern" must be a non-empty string.',
    };
  }

  if (pattern.includes('\0')) {
    return {
      ok: false,
      error: 'Error: Null bytes are not allowed in glob "pattern".',
    };
  }

  if (pattern.length > MAX_PATTERN_LENGTH) {
    return {
      ok: false,
      error: `Error: Glob "pattern" exceeds maximum length of ${MAX_PATTERN_LENGTH} characters.`,
    };
  }

  const expandedResult = expandBraces(pattern);
  if (!expandedResult.ok) {
    return expandedResult;
  }

  const patterns: string[] = [];
  const compiledSegments: string[][] = [];
  const seen = new Set<string>();

  for (const rawExpanded of expandedResult.expanded) {
    const validated = normalizeAndValidateExpandedPattern(rawExpanded);
    if (!validated.ok) {
      return validated;
    }
    if (!seen.has(validated.normalized)) {
      seen.add(validated.normalized);
      patterns.push(validated.normalized);
      compiledSegments.push(validated.segments);
    }
  }

  return {
    ok: true,
    value: {
      patterns,
      matches(relativePosixPath: string): boolean {
        if (relativePosixPath.length === 0) {
          return false;
        }
        const targetSegs = relativePosixPath.split('/');
        if (targetSegs.some((seg) => seg.length === 0)) {
          return false;
        }
        return compiledSegments.some((patSegs) =>
          matchSegments(patSegs, targetSegs),
        );
      },
    },
  };
}
