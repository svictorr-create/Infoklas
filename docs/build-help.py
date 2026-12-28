#!/usr/bin/env python3
"""Збирає довідку для системи з інструкцій docs/*.md: server/help/*.html і server/help/img/*.webp.
Запускайте після кожної зміни інструкцій чи знімків:  pip install markdown-it-py pillow && python3 docs/build-help.py"""
import html, re, shutil
from pathlib import Path
from urllib.parse import unquote
from markdown_it import MarkdownIt
from PIL import Image

DOCS = Path(__file__).resolve().parent
OUT = DOCS.parent / 'server' / 'help'
BOOKS = ['teacher', 'admin', 'mobile', 'student']

shutil.rmtree(OUT, ignore_errors=True)
(OUT / 'img').mkdir(parents=True)
md = MarkdownIt('commonmark', {'html': False}).enable('table')
used, bad = set(), []

def slug(t):   # як GitHub: на ці якорі посилається зміст інструкцій
    return re.sub(r'\s', '-', re.sub(r'[^\w\s-]', '', t.strip().lower()))

for book in BOOKS:
    src = (DOCS / f'{book}.md').read_text(encoding='utf-8')
    src = re.sub(r'^## Зміст\n.*?(?=^---|^## )', '', src, flags=re.S | re.M)   # зміст будує сама сторінка довідки
    src = re.sub(r'^---\n\s*---$', '---', src, flags=re.M)
    tokens, ids = md.parse(src), set()
    for i, t in enumerate(tokens):
        if t.type == 'heading_open':
            s = slug(''.join(c.content for c in tokens[i + 1].children or [] if c.type in ('text', 'code_inline')))
            t.attrSet('id', s); ids.add(s)
            n = re.match(r'(\d+)\. ', tokens[i + 1].content)
            if n and t.tag == 'h2': t.attrSet('data-n', n[1])
        for c in t.children or []:
            if c.type == 'image':
                name = Path(c.attrGet('src')).name; used.add(name)
                c.attrSet('src', 'help/img/' + Path(name).stem + '.webp'); c.attrSet('loading', 'lazy'); c.attrSet('class', 'zoomable')
            elif c.type == 'link_open':
                h = c.attrGet('href')
                if h.startswith('#'): c.attrSet('data-anchor', h[1:]); c.attrSet('href', '#')
                elif h.endswith('.md'): c.attrSet('href', '#/guide/' + h[:-3])
                else: c.attrSet('target', '_blank'); c.attrSet('rel', 'noopener')
    out = md.renderer.render(tokens, md.options, {})
    out = re.sub(r'data-anchor="([^"]+)"', lambda m: f'data-anchor="{html.escape(unquote(m[1]))}"', out)
    bad += [f'{book}: #{a}' for a in re.findall(r'data-anchor="([^"]+)"', out) if a not in ids]
    (OUT / f'{book}.html').write_text(out, encoding='utf-8')

for name in sorted(used):
    im = Image.open(DOCS / 'img' / name).convert('RGB')
    if im.width > 1200: im = im.resize((1200, round(im.height * 1200 / im.width)), Image.LANCZOS)
    im.save(OUT / 'img' / (Path(name).stem + '.webp'), quality=78, method=6)
print('Малюнків:', len(used), '· розмір, КБ:', sum(f.stat().st_size for f in OUT.rglob('*') if f.is_file()) // 1024, '· биті посилання:', bad or 'немає')
