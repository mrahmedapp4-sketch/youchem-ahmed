export interface ImportedExamQuestion {
  question: string;
  correct_answer: string;
  image: string;
  options: string[];
  explanation: string;
}

export interface ExamViewImportResult {
  questions: ImportedExamQuestion[];
  skippedEssays: number;
  skippedUnsupported: number;
  missingImages: string[];
  /** Set for YouChem files (made by scripts/word-exams-to-html.py). */
  format?: 'youchem' | 'examview';
  title?: string;
  /** e.g. "Lesson 1-9: Boiling-Point Elevation & Freezing-Point Depression" */
  lesson?: string;
  /** Problems that make the file unsafe to import; nothing is imported when present. */
  errors?: string[];
}

const LETTERS = ['A', 'B', 'C', 'D'];

/** Text of an element, keeping <sub>/<sup> (chemical formulas) and nothing else. */
function richText(element: Element): string {
  let out = '';
  element.childNodes.forEach(node => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent || '';
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const child = node as Element;
      const tag = child.tagName.toLowerCase();
      if (tag === 'br') out += ' ';
      else if (tag === 'sub' || tag === 'sup') {
        const inner = (child.textContent || '').replace(/\s+/g, ' ');
        out += inner.trim() ? `<${tag}>${inner}</${tag}>` : inner;
      } else if (tag !== 'script' && tag !== 'style') out += richText(child);
    }
  });
  return out.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * YouChem exam HTML: <section class="yc-question" data-answer="B"> with
 * .yc-text, <ol class="yc-options"><li data-letter="A">…</li>…</ol> and an
 * optional .yc-explanation. Strict: one bad question rejects the whole file.
 */
function parseYouChemHtml(document: Document): ExamViewImportResult {
  const exam = document.querySelector('.yc-exam');
  const sections = Array.from(document.querySelectorAll('.yc-question'));
  const errors: string[] = [];
  const questions: ImportedExamQuestion[] = sections.map((section, index) => {
    const n = index + 1;
    const textEl = section.querySelector('.yc-text') || section.querySelector('.yc-stem');
    const question = textEl ? richText(textEl) : '';
    if (!question) errors.push(`السؤال ${n}: نص السؤال فاضي`);

    const options = ['', '', '', ''];
    const items = Array.from(section.querySelectorAll('.yc-options > li'));
    if (items.length !== 4) errors.push(`السؤال ${n}: فيه ${items.length} اختيارات بدل 4`);
    items.forEach((item, i) => {
      const letter = (item.getAttribute('data-letter') || LETTERS[i] || '').toUpperCase();
      const slot = LETTERS.indexOf(letter);
      if (slot < 0) return errors.push(`السؤال ${n}: اختيار بحرف غير معروف "${letter}"`);
      if (options[slot]) errors.push(`السؤال ${n}: الاختيار ${letter} متكرر`);
      options[slot] = richText(item);
    });
    LETTERS.forEach((letter, i) => { if (items.length === 4 && !options[i]) errors.push(`السؤال ${n}: الاختيار ${letter} فاضي`); });

    const answer = (section.getAttribute('data-answer') || '').trim().toUpperCase();
    if (!LETTERS.includes(answer)) errors.push(`السؤال ${n}: مفيش إجابة صحيحة`);

    let explanation = '';
    const explanationEl = section.querySelector('.yc-explanation');
    if (explanationEl) {
      const clone = explanationEl.cloneNode(true) as Element;
      clone.querySelectorAll('b, strong').forEach(label => {
        if (/^\s*(answer|الإجابة)/i.test(label.textContent || '')) label.remove();
      });
      explanation = richText(clone).replace(/^[–—:-]\s*/, '');
    }
    return { question, options, correct_answer: answer, image: '', explanation };
  });
  if (!sections.length) errors.push('الملف مفيهوش أسئلة');
  return {
    questions: errors.length ? [] : questions,
    skippedEssays: 0,
    skippedUnsupported: 0,
    missingImages: [],
    format: 'youchem',
    title: exam?.getAttribute('data-title') || document.title || '',
    lesson: exam?.getAttribute('data-lesson') || '',
    errors,
  };
}

/** Reads an exam HTML file: YouChem format (from Word) or ExamView export. */
export function parseExamHtml(html: string): ExamViewImportResult {
  const document = new DOMParser().parseFromString(html, 'text/html');
  if (document.querySelector('.yc-question')) return parseYouChemHtml(document);
  return { ...parseExamViewHtml(html), format: 'examview' };
}

/**
 * Picks the lesson an imported exam belongs to, from "Lesson 1-9: Title".
 * Matches the lesson number ("1-9") or the title; returns a lesson only when
 * exactly one lesson matches, so it never guesses between two.
 */
export function matchLessonForExam<L extends { id: string; title: string }>(lessonLine: string | undefined, lessons: L[]): L | null {
  if (!lessonLine) return null;
  const norm = (s: string) => s.toLowerCase().replace(/[‐-―−]/g, '-').replace(/&/g, 'and').replace(/[^\p{L}\p{N}-]+/gu, ' ').trim();
  const code = lessonLine.match(/(\d+)\s*[-–—./]\s*(\d+)/);
  const topic = norm(lessonLine.replace(/^[^:]*:/, ''));
  const byCode = code
    ? lessons.filter(l => new RegExp(`(^|\\D)${code[1]}\\s*[-–—./]\\s*${code[2]}(\\D|$)`).test(l.title))
    : [];
  if (byCode.length === 1) return byCode[0];
  const pool = byCode.length > 1 ? byCode : lessons;
  if (topic.length < 4) return null;
  const full = norm(lessonLine);
  // Strongest rule first; the first rule with exactly one hit wins.
  const rules: Array<(title: string) => boolean> = [
    title => title === topic || title === full,
    title => title.includes(topic),
    title => title.length >= 6 && topic.includes(title),
  ];
  for (const rule of rules) {
    const hits = pool.filter(l => rule(norm(l.title)));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null; // ambiguous: let the teacher choose
  }
  return null;
}

function cleanText(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll('script, style, select, textarea, input, .spacer').forEach(node => node.remove());
  clone.querySelectorAll('br').forEach(node => node.replaceWith(clone.ownerDocument!.createTextNode(' ')));
  clone.querySelectorAll('img').forEach(node => {
    const image = node as HTMLImageElement;
    const name = image.getAttribute('alt') || image.getAttribute('src') || 'صورة';
    node.replaceWith(clone.ownerDocument!.createTextNode(`[صورة غير مرفقة: ${name}]`));
  });
  return (clone.textContent || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parseExamViewHtml(html: string): ExamViewImportResult {
  const document = new DOMParser().parseFromString(html, 'text/html');
  const scripts = Array.from(document.querySelectorAll('script')).map(script => script.textContent || '').join('\n');
  const questionTypes = scripts.match(/\bqtypeMap\s*=\s*['"]([^'"]+)['"]/i)?.[1] || '';
  const encodedAnswers = new Map<number, string>();
  const answerPattern = /\bansMap\[(\d+)\]\s*=\s*['"]([^'"]*)['"]/gi;
  for (const match of scripts.matchAll(answerPattern)) {
    encodedAnswers.set(Number(match[1]), match[2]);
  }

  const controls = Array.from(document.querySelectorAll<HTMLSelectElement>('select[name^="MC:"]'));
  const questions: ImportedExamQuestion[] = [];
  const missingImages = new Set<string>();
  const skippedEssays = document.querySelectorAll('textarea[name^="ES:"]').length;
  let skippedUnsupported = 0;

  for (const control of controls) {
    const indexMatch = control.name.match(/:(\d+)$/);
    const questionIndex = indexMatch ? Number(indexMatch[1]) - 1 : -1;
    const row = control.closest('tr');
    const cells = row ? Array.from(row.children).filter((child): child is HTMLTableCellElement =>
      child instanceof HTMLTableCellElement,
    ) : [];
    const contentCell = cells[2];
    if (questionIndex < 0 || !contentCell) {
      skippedUnsupported++;
      continue;
    }

    const prompt = Array.from(contentCell.children).find(child => child.classList.contains('default'));
    const question = prompt ? cleanText(prompt) : '';
    const optionTable = Array.from(contentCell.querySelectorAll('table'))
      .find(table => table.querySelector('.choice'));
    const optionRows = optionTable ? Array.from(optionTable.querySelectorAll('tr')) : [];
    const options = ['', '', '', ''];
    for (const optionRow of optionRows) {
      const cells = Array.from(optionRow.children).filter((child): child is HTMLTableCellElement =>
        child instanceof HTMLTableCellElement,
      );
      for (let cellIndex = 0; cellIndex < cells.length; cellIndex++) {
        const label = cells[cellIndex].querySelector('.choice')?.textContent?.trim().toUpperCase();
        const optionIndex = ['A', 'B', 'C', 'D'].indexOf(label || '');
        const optionTextCell = cells[cellIndex + 1];
        if (optionIndex >= 0 && optionTextCell) {
          options[optionIndex] = cleanText(optionTextCell);
          cellIndex++;
        }
      }
    }

    const encoded = encodedAnswers.get(questionIndex);
    const answerType = questionTypes.charAt(questionIndex);
    let correctAnswer = '';
    if (encoded && answerType && answerType !== 'B') {
      const key = (questionIndex % 31) + 1;
      let decoded = '';
      for (let i = 0; i < encoded.length; i += 2) {
        const byte = Number.parseInt(encoded.slice(i, i + 2), 16);
        if (!Number.isNaN(byte)) decoded += String.fromCharCode(byte ^ key);
      }
      correctAnswer = decoded.trim().toUpperCase();
    }

    if (!question || options.some(option => !option) || !['A', 'B', 'C', 'D'].includes(correctAnswer)) {
      skippedUnsupported++;
      continue;
    }

    for (const image of prompt?.querySelectorAll('img') || []) {
      missingImages.add(image.getAttribute('alt') || image.getAttribute('src') || 'صورة');
    }
    questions.push({ question, correct_answer: correctAnswer, image: '', options, explanation: '' });
  }

  return { questions, skippedEssays, skippedUnsupported, missingImages: Array.from(missingImages) };
}
