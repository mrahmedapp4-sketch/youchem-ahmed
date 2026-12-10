"""Convert YouChem Word quizzes (.docx) into HTML files the platform imports.

usage:  python scripts/word-exams-to-html.py <folder-or-docx> [output-folder]

Expected Word layout (the standard YouChem quiz template):
    Quiz 9
    Lesson 1-9: <title>
    1.<tab>question text            (numbered questions)
    (A)<tab>option ... (D)<tab>option
    ...
    Model Answers – Quiz 9
    1.<tab>(D)  – explanation       (one line per question)

Subscripts / superscripts (CaCl2, Kf, Na+) are kept as <sub>/<sup>.
Every file is checked strictly: each question needs a text, 4 options and a
model answer, numbered 1..N without gaps. If anything is off the file is NOT
written and the problem is printed, so no broken exam reaches the platform.
Needs only the Python standard library.
"""
import html
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
LETTERS = 'ABCD'


def run_text(run):
    """Text of one <w:r>, HTML-escaped, wrapped in <sub>/<sup> when needed."""
    parts = []
    for node in run:
        tag = node.tag
        if tag == W + 't':
            parts.append(html.escape(node.text or '', quote=False))
        elif tag in (W + 'tab', W + 'ptab'):
            parts.append('\t')
        elif tag in (W + 'br', W + 'cr'):
            parts.append(' ')
        elif tag == W + 'noBreakHyphen':
            parts.append('-')
        elif tag == W + 'sym':
            parts.append(chr(int(node.get(W + 'char'), 16)))
    text = ''.join(parts)
    if not text.strip():
        return text
    align = run.find(f'{W}rPr/{W}vertAlign')
    kind = align.get(W + 'val') if align is not None else ''
    if kind == 'subscript':
        return f'<sub>{text}</sub>'
    if kind == 'superscript':
        return f'<sup>{text}</sup>'
    return text


def paragraph_text(paragraph):
    # runs may sit inside hyperlinks / smart tags, so walk all descendants
    return ''.join(run_text(r) for r in paragraph.iter(W + 'r'))


def tidy(text):
    text = text.replace(' ', ' ')
    text = re.sub(r'[ \t]+', ' ', text).strip()
    # merge neighbouring tags produced by split runs: <sub>2</sub><sub>4</sub>
    text = re.sub(r'</(sub|sup)><\1>', '', text)
    # keep spaces outside the tags so "<sub> f</sub>" never happens
    text = re.sub(r'<(sub|sup)>\s+', r' <\1>', text)
    text = re.sub(r'\s+</(sub|sup)>', r'</\1> ', text)
    text = re.sub(r' {2,}', ' ', text).strip()
    # Option / answer letters written as circled letters (Ⓐ … Ⓓ, ⓐ … ⓓ) → (A) … (D)
    return re.sub(r'^(\d+[.)]\s*)?([Ⓐ-Ⓓⓐ-ⓓ])',
                  lambda m: (m.group(1) or '') + '(' + 'ABCD'[(ord(m.group(2)) - 0x24B6) % 26] + ')', text)


def read_paragraphs(docx):
    with zipfile.ZipFile(docx) as archive:
        root = ET.fromstring(archive.read('word/document.xml'))
    return [paragraph_text(p) for p in root.iter(W + 'p')]


QUESTION = re.compile(r'^(\d+)[.)]\s+(?!\(?[A-D]\))(.+)$', re.S)
OPTION = re.compile(r'^\(?([A-D])\)\s*(.+)$', re.S)
ANSWER = re.compile(r'^(\d+)[.)]\s*\(?([A-D])\)?\s*(?:[–—-]\s*)?(.*)$', re.S)


def parse(docx):
    lines = [l for l in (p.replace('\t', ' \t ') for p in read_paragraphs(docx))]
    lines = [tidy(l) for l in lines]
    lines = [l for l in lines if l]
    errors = []

    title = next((l for l in lines if re.match(r'^Quiz\s+\d+', l, re.I)), Path(docx).stem)
    lesson = next((l for l in lines if re.match(r'^Lesson\s+\d', l, re.I)), '')

    split = next((i for i, l in enumerate(lines) if re.match(r'^Model Answers', l, re.I)), None)
    if split is None:
        return None, ['missing the "Model Answers" section']
    body, answers_part = lines[:split], lines[split + 1:]

    questions, current = [], None
    for line in body:
        q = QUESTION.match(line)
        o = OPTION.match(line)
        if o and current is not None:
            letter, text = o.group(1), o.group(2).strip()
            if letter in current['options']:
                errors.append(f'Q{current["n"]}: option {letter} appears twice')
            current['options'][letter] = text
        elif q:
            current = {'n': int(q.group(1)), 'text': q.group(2).strip(), 'options': {}}
            questions.append(current)
        elif current is not None and not current['options']:
            current['text'] += ' ' + line  # question text that wraps onto a new paragraph
        elif current is not None:
            errors.append(f'Q{current["n"]}: unexpected line after options: {line[:60]!r}')

    answers = {}
    for line in answers_part:
        a = ANSWER.match(line)
        if a:
            n = int(a.group(1))
            if n in answers:
                errors.append(f'answer {n} appears twice')
            answers[n] = (a.group(2), a.group(3).strip())
        elif answers and not re.match(r'^Lesson\s+\d', line, re.I):
            last = max(answers)
            answers[last] = (answers[last][0], (answers[last][1] + ' ' + line).strip())

    if not questions:
        errors.append('no questions found')
    for i, q in enumerate(questions, 1):
        if q['n'] != i:
            errors.append(f'question numbering jumps: expected {i}, found {q["n"]}')
        missing = [l for l in LETTERS if not q['options'].get(l)]
        if missing:
            errors.append(f'Q{q["n"]}: missing option(s) {", ".join(missing)}')
        if q['n'] not in answers:
            errors.append(f'Q{q["n"]}: no model answer')
    extra = sorted(set(answers) - {q['n'] for q in questions})
    if extra:
        errors.append(f'model answers for questions that do not exist: {extra}')
    for q in questions:
        q['answer'], q['explanation'] = answers.get(q['n'], ('', ''))
    return {'title': title, 'lesson': lesson, 'questions': questions}, errors


PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="youchem-exam">
<title>{title}</title>
<style>
body{{font-family:Alexandria,"Segoe UI",Arial,sans-serif;max-width:860px;margin:32px auto;padding:0 20px;color:#1d1d1f;line-height:1.6}}
h1{{margin:0;font-size:26px}} .yc-lesson{{color:#0071e3;font-weight:600;margin:4px 0 24px}}
.yc-question{{border:1px solid #d2d2d7;border-radius:14px;padding:16px 20px;margin:0 0 14px;break-inside:avoid}}
.yc-stem{{font-weight:600;margin:0 0 10px}} .yc-num{{color:#0071e3}}
.yc-options{{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:6px 18px}}
.yc-options li{{padding:6px 10px;border-radius:9px}} .yc-options li::before{{content:"(" attr(data-letter) ") ";font-weight:700}}
.yc-options li.yc-correct{{background:#e8f8ee;color:#0a6b31;font-weight:600}}
.yc-explanation{{margin:10px 0 0;font-size:14px;color:#515154}} .yc-explanation b{{color:#0a6b31}}
@media print{{body{{margin:0}}}}
</style>
</head>
<body>
<main class="yc-exam" data-title="{title}" data-lesson="{lesson}">
<h1>{title}</h1>
<p class="yc-lesson">{lesson}</p>
{questions}
</main>
</body>
</html>
"""


def to_html(exam):
    blocks = []
    for q in exam['questions']:
        options = '\n'.join(
            f'    <li data-letter="{l}"{" class=\"yc-correct\"" if l == q["answer"] else ""}>{q["options"][l]}</li>'
            for l in LETTERS
        )
        explanation = (f'\n  <p class="yc-explanation"><b>Answer ({q["answer"]})</b> – {q["explanation"]}</p>'
                       if q['explanation'] else '')
        blocks.append(
            f'<section class="yc-question" data-number="{q["n"]}" data-answer="{q["answer"]}">\n'
            f'  <p class="yc-stem"><span class="yc-num">{q["n"]}.</span> <span class="yc-text">{q["text"]}</span></p>\n'
            f'  <ol class="yc-options">\n{options}\n  </ol>{explanation}\n</section>'
        )
    # title/lesson are already HTML-escaped text; attributes also need quotes escaped
    attr = lambda s: s.replace('"', '&quot;')
    return PAGE.format(title=exam['title'], lesson=attr(exam['lesson']), questions='\n'.join(blocks))


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    source = Path(sys.argv[1])
    files = sorted(source.glob('*.docx')) if source.is_dir() else [source]
    files = [f for f in files if not f.name.startswith('~$')]  # Word lock files
    out_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else (source if source.is_dir() else source.parent) / 'html'
    out_dir.mkdir(parents=True, exist_ok=True)
    failed = 0
    for docx in files:
        exam, errors = parse(docx)
        if errors:
            failed += 1
            print(f'FAILED  {docx.name}')
            for e in errors:
                print(f'        - {e}')
            continue
        target = out_dir / (docx.stem + '.html')
        target.write_text(to_html(exam), encoding='utf-8')
        print(f'OK      {docx.name}  ->  {target.name}  ({len(exam["questions"])} questions)')
    print(f'\n{len(files) - failed} converted, {failed} failed. Output: {out_dir}')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
