const CODING_LANGUAGES = [
  'Python',
  'JavaScript',
  'TypeScript',
  'Java',
  'C++',
  'C#',
  'C',
  'Go',
  'Rust',
  'PHP',
  'Ruby',
  'Swift',
  'Kotlin',
  'Dart',
  'SQL',
  'Bash',
  'PowerShell',
  'R',
  'Scala',
  'Lua'
];

const UNMISTAKABLE_CODE_PATTERNS = [
  /```[\s\S]*```/,
  /^\s*#!(?:\/usr)?\/bin\//m,
  /^\s*#(?:include|define|pragma|ifdef|ifndef)\b/m,
  /\b(?:function\s+\w+\s*\(|def\s+\w+\s*\([^)]*\)\s*:|fn\s+\w+\s*\(|func\s+\w+\s*\()/,
  /(?:^|[^\w])(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/m,
  /=>\s*(?:\{|\(|[A-Za-z0-9_"'`[])/,
  /===|!==|::\s*[A-Za-z_]|->\s*[A-Za-z_]/,
  /<\/[A-Za-z][\w-]*>|<\s*[A-Za-z][\w-]*(?:\s+[\w:-]+=(?:"[^"]*"|'[^']*'|\{[^}]*\}))*\s*\/?>/,
  /\b(?:System\.out\.print|console\.(?:log|error|warn)|fmt\.Print|std::|printf\s*\(|println!\s*\()/,
  /\bSELECT\b[\s\S]+\bFROM\b/i,
  /\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|DATABASE|INDEX|VIEW)\b/i,
  /;\s*(?:\/\/.*)?$/m
];

const SECONDARY_CODE_PATTERNS = [
  /\b(?:import|export|from|package|namespace|using|require)\b/,
  /\b(?:public|private|protected|static|final|override|async|await|struct|enum|interface|impl)\b/,
  /\b(?:if|else if|elif|for|while|switch|catch|try)\s*\([^)]*\)/,
  /\breturn\s+[^;\n]+;/,
  /[A-Za-z_]\w*\.[A-Za-z_]\w*\([^)]*\)/,
  /\{[\s\S]*\}/,
  /\[[^\]]+\]/,
  /(?:&&|\|\||!=|==|<=|>=|\+=|-=|\*=|\/=|\+\+|--)/,
  /^\s*\/\/|\/\*[\s\S]*?\*\//m,
  /^\s*(?:public|private|def|class|struct|func|fn)\s+/m
];

/**
 * Heuristically determine whether selected text is source code rather than
 * natural-language prose or a plain prompt.
 */
function isLikelyCode(rawText) {
  const text = (rawText || '').trim();
  if (text.length < 3) return false;

  for (const re of UNMISTAKABLE_CODE_PATTERNS) {
    if (re.test(text)) {
      return true;
    }
  }

  let score = 0;
  for (const re of SECONDARY_CODE_PATTERNS) {
    if (re.test(text)) {
      score += 1;
      if (score >= 2) return true;
    }
  }

  // Indented multi-line blocks with code punctuation (e.g., Python/YAML/JSON)
  const lines = text.split(/\r?\n/);
  if (lines.length >= 2) {
    const indentedCodeLines = lines.filter((l) => /^(?:\t| {2,})\S/.test(l)).length;
    const symbolCount = (text.match(/[{}()[\];=<>+\-*/]/g) || []).length;
    if (indentedCodeLines >= 1 && symbolCount >= 3) {
      return true;
    }
    if (/^\s*\{[\s\S]*":\s*[\s\S]*\}\s*$/.test(text)) {
      return true;
    }
  }

  return false;
}

module.exports = {
  CODING_LANGUAGES,
  isLikelyCode
};
