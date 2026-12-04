// Pure DOM-safe Markdown parser (zero innerHTML / zero XSS risk).
// Supports headings, paragraphs, bullet lists, numbered lists, compact pipe tables, **bold**, and `code`.

export interface InlineRun {
  kind: 'text' | 'bold' | 'code';
  value: string;
}

export type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; runs: InlineRun[] }
  | { kind: 'paragraph'; runs: InlineRun[] }
  | { kind: 'ul'; items: InlineRun[][] }
  | { kind: 'ol'; items: InlineRun[][] }
  | { kind: 'table'; headers: InlineRun[][]; rows: InlineRun[][][] };

export function parseInline(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      runs.push({ kind: 'text', value: text.slice(last, match.index) });
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      runs.push({ kind: 'bold', value: token.slice(2, -2) });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      runs.push({ kind: 'code', value: token.slice(1, -1) });
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    runs.push({ kind: 'text', value: text.slice(last) });
  }
  return runs.length ? runs : [{ kind: 'text', value: text }];
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed);
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = (raw ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Headings (# / ## / ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1].length as 1 | 2 | 3,
        runs: parseInline(headingMatch[2].trim()),
      });
      i++;
      continue;
    }

    // Markdown pipe table (header row + separator row)
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(trimmed).map(parseInline);
      i += 2;
      const rows: InlineRun[][][] = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes('|')) break;
        rows.push(splitTableRow(rowLine).map(parseInline));
        i++;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // Unordered list (-, *, •)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: InlineRun[][] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(parseInline(lines[i].trim().replace(/^[-*•]\s+/, '')));
        i++;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    // Ordered list (1. / 1) )
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: InlineRun[][] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(parseInline(lines[i].trim().replace(/^\d+[.)]\s+/, '')));
        i++;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    // Paragraph (join consecutive plain lines until blank or structural line)
    const para: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        /^(#{1,3})\s+/.test(next) ||
        /^[-*•]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      para.push(next);
      i++;
    }
    blocks.push({ kind: 'paragraph', runs: parseInline(para.join(' ')) });
  }

  return blocks;
}
