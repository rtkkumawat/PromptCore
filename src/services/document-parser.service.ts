export interface ParsedDocument {
  text: string;
  format: 'pdf' | 'docx' | 'text' | 'markdown' | 'html';
  characterCount: number;
  warnings: string[];
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[\t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripHtml(html: string): string {
  return normalizeText(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<\/div>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&#39;/gi, "'")
      .replace(/&quot;/gi, '"'),
  );
}

export async function parseDocument(file: {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}): Promise<ParsedDocument> {
  const name = file.originalname.toLowerCase();
  const mime = file.mimetype.toLowerCase();
  const warnings: string[] = [];
  let text = '';
  let format: ParsedDocument['format'];

  if (name.endsWith('.pdf') || mime === 'application/pdf') {
    format = 'pdf';
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: new Uint8Array(file.buffer) });
    try {
      const result = await parser.getText({
        lineEnforce: true,
        lineThreshold: 4.6,
        cellSeparator: '\t',
        cellThreshold: 7,
      });
      text = result.text;
      if (!text.trim()) warnings.push('The PDF contains no extractable text. It may be image-only or scanned.');
    } finally {
      await parser.destroy();
    }
  } else if (
    name.endsWith('.docx') ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    format = 'docx';
    const mammoth = await import('mammoth');
    const result = await mammoth.extractRawText({ buffer: file.buffer });
    text = result.value;
    warnings.push(...result.messages.map((message) => message.message));
  } else if (name.endsWith('.html') || name.endsWith('.htm') || mime === 'text/html') {
    format = 'html';
    text = stripHtml(file.buffer.toString('utf8'));
  } else if (name.endsWith('.md') || name.endsWith('.markdown') || mime === 'text/markdown') {
    format = 'markdown';
    text = file.buffer.toString('utf8');
  } else if (
    name.endsWith('.txt') ||
    mime.startsWith('text/plain') ||
    !mime ||
    mime === 'application/octet-stream'
  ) {
    format = 'text';
    text = file.buffer.toString('utf8');
  } else {
    throw new Error(`Unsupported document format: ${file.originalname} (${file.mimetype})`);
  }

  text = normalizeText(text);
  if (!text) throw new Error('The uploaded document did not contain readable text');

  return { text, format, characterCount: text.length, warnings };
}
