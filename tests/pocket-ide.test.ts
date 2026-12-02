import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function loadPocketTestApi(initialStorage: Record<string, string> = {}) {
  const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
  const match = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/);
  assert.ok(match, 'Inline <script> tag must exist in index.html');
  const scriptCode = match[1];

  // Ensure node --check passes on extracted script
  const tmpFile = '/tmp/pocket-ide-unit-check.js';
  fs.writeFileSync(tmpFile, scriptCode);
  execFileSync(process.execPath, ['--check', tmpFile]);

  const store = new Map<string, string>(Object.entries(initialStorage));
  const noop = () => {};
  function makeEl(tag = 'div'): any {
    const el: any = {
      tagName: tag.toUpperCase(),
      value: '',
      innerHTML: '',
      textContent: '',
      className: '',
      style: { setProperty: noop },
      dataset: {},
      children: [],
      childNodes: [],
      selectionStart: 0,
      selectionEnd: 0,
      offsetParent: null,
      offsetHeight: 21,
      classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
      setAttribute: noop,
      getAttribute: () => null,
      addEventListener: noop,
      appendChild(c: any) {
        this.children.push(c);
        this.childNodes.push(c);
        return c;
      },
      insertBefore(c: any) {
        this.children.push(c);
        return c;
      },
      removeChild(c: any) {
        this.children = this.children.filter((x: any) => x !== c);
      },
      querySelector() {
        return makeEl();
      },
      querySelectorAll() {
        return [];
      },
      focus: noop,
      select: noop,
      setSelectionRange: noop,
      setRangeText: noop,
      getBoundingClientRect: () => ({ height: 21, left: 0, top: 0, width: 100 }),
    };
    Object.defineProperty(el, 'firstChild', {
      get() {
        return el.children[0] || makeEl('span');
      },
    });
    Object.defineProperty(el, 'lastChild', {
      get() {
        return el.children[el.children.length - 1] || makeEl('span');
      },
    });
    return el;
  }

  const byId = new Map<string, any>();
  const getBySel = (sel: string) => {
    if (sel.startsWith('#')) {
      const id = sel.slice(1);
      if (!byId.has(id)) byId.set(id, makeEl());
      return byId.get(id);
    }
    return makeEl();
  };

  const doc: any = {
    documentElement: {
      dataset: {},
      style: { setProperty: noop },
    },
    body: makeEl('body'),
    activeElement: null,
    querySelector: getBySel,
    querySelectorAll: () => [],
    createElement: (tag: string) => makeEl(tag),
    createDocumentFragment: () => makeEl('frag'),
    addEventListener: noop,
    execCommand: () => false,
  };

  const win: any = {
    __PK_TEST__: true,
    document: doc,
    addEventListener: noop,
    innerWidth: 1200,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => '21px', backgroundColor: '#21252b' }),
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
    },
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    DataView,
    Blob,
    RegExp,
    Function,
    DOMParser: class {
      parseFromString() {
        return { title: 'Document' };
      }
    },
    navigator: { userAgent: 'node', onLine: true },
    location: { protocol: 'http:' },
    setTimeout,
    clearTimeout,
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
  };
  win.window = win;

  vm.runInNewContext(scriptCode, win);
  return { api: win.__PK_TEST__, store };
}

test('HTML linter catches unclosed and mismatched tags', () => {
  const { api } = loadPocketTestApi();
  assert.equal(api.lintHTML('<div><p>Hello</p><img src="a.jpg"></div>').length, 0);
  const errs = api.lintHTML('<div><p>Hello</div>');
  assert.equal(errs.length, 1);
  assert.match(errs[0].msg, /<p> is not closed/);
});

test('CSS linter catches unclosed comments, missing colons, missing semicolons, and unmatched braces', () => {
  const { api } = loadPocketTestApi();
  assert.equal(api.lintCSS('body {\n  color: #56b6c2;\n  margin: 0;\n}').length, 0);
  assert.equal(api.lintCSS('/* ok */\n@media (max-width: 600px) {\n  .a { display: flex; }\n}').length, 0);

  const missingColon = api.lintCSS('body {\n  color red;\n}');
  assert.ok(missingColon.some((p: any) => /missing colon/i.test(p.msg)));

  const missingSemi = api.lintCSS('body {\n  color: red\n  background: blue;\n}');
  assert.ok(missingSemi.some((p: any) => /missing semicolon/i.test(p.msg)));

  const unclosedBrace = api.lintCSS('body {\n  color: red;\n');
  assert.ok(unclosedBrace.some((p: any) => /unclosed \{/i.test(p.msg)));

  const unclosedComment = api.lintCSS('/* oops\nbody {}');
  assert.ok(unclosedComment.some((p: any) => /unclosed comment/i.test(p.msg)));

  // Multi-line CSS values and colons inside strings/parens must not produce false positives
  const multiLineCss = [
    '.card {',
    '  box-shadow:',
    '    0 2px 4px rgba(0,0,0,0.1),',
    '    0 8px 16px rgba(0,0,0,0.2);',
    '  background: linear-gradient(',
    '    to bottom,',
    '    #ffffff,',
    '    #000000',
    '  );',
    '  background-image: url("https://example.com/a.png");',
    '  color: #56b6c2;',
    '}',
  ].join('\n');
  assert.equal(api.lintCSS(multiLineCss).length, 0);
});

test('indentText indents and outdents selected lines while preserving selection bounds', () => {
  const { api } = loadPocketTestApi();
  const ind = api.indentText('alpha\nbeta\ngamma', 0, 10, false);
  assert.equal(ind.text, '  alpha\n  beta');
  assert.equal(ind.start, 0);
  assert.equal(ind.end, 14);

  const out = api.indentText('  alpha\n  beta\ngamma', 2, 14, true);
  assert.equal(out.text, 'alpha\nbeta');
  assert.equal(out.start, 0);
  assert.equal(out.end, 10);
});

test('JS linter validates syntax without executing code', () => {
  const { api } = loadPocketTestApi();
  assert.equal(api.lintJS('const x = 1 + 2;\nfunction hi() { return x; }').length, 0);
  const bad = api.lintJS('const x = ;\nconsole.log(1);');
  assert.equal(bad.length, 1);
  assert.equal(bad[0].tab, 'js');
});

test('HTML and CSS Emmet expand accurately', () => {
  const { api } = loadPocketTestApi();
  const htmlRes = api.expand('ul>li*3', '');
  assert.ok(htmlRes);
  assert.equal(htmlRes.text, '<ul>\n  <li></li>\n  <li></li>\n  <li></li>\n</ul>');

  const cssFlex = api.expandCSS('df');
  assert.equal(cssFlex.text, 'display: flex;');
  const cssPad = api.expandCSS('p16');
  assert.equal(cssPad.text, 'padding: 16px;');
  const cssWidth = api.expandCSS('w100p');
  assert.equal(cssWidth.text, 'width: 100%;');
});

test('CSS color parser and formatter handle hex, rgb, and hsl', () => {
  const { api } = loadPocketTestApi();
  assert.deepEqual({ ...api.colorToRgba('#56b6c2') }, { r: 86, g: 182, b: 194, a: 1 });
  assert.deepEqual({ ...api.colorToRgba('#f0a') }, { r: 255, g: 0, b: 170, a: 1 });
  assert.equal(api.rgbaToHex(86, 182, 194), '#56b6c2');

  const found = api.findColorAt('body {\n  color: rgba(86, 182, 194, 0.5);\n}', 18);
  assert.ok(found);
  assert.equal(found.kind, 'rgb');
  assert.equal(found.r, 86);
  assert.equal(found.a, 0.5);

  assert.equal(api.formatColor(86, 182, 194, 1, 'hsl'), 'hsl(187, 47%, 55%)');
});

test('Preview strips asset data URIs while single-file build inlines them', () => {
  const { api } = loadPocketTestApi();
  api.clearAssets();
  api.addAsset('cat.jpg', 'image/jpeg', new Uint8Array([1, 2, 3, 4]));

  const html = '<img src="cat.jpg" alt=""><style>body{background:url(cat.jpg)}</style>';
  const stripped = api.stripPreviewAssets(html);
  assert.ok(stripped.includes('data-pk-src="cat.jpg"'));
  assert.ok(!stripped.includes('data:image/jpeg;base64,'));

  const inlined = api.withAssets(html);
  assert.ok(inlined.includes('data:image/jpeg;base64,'));
});

test('Legacy v3 storage migrates to projects and detects missing script.js', () => {
  const legacyHtml = '<!DOCTYPE html><html><body><h1>Hi</h1></body></html>';
  const { api } = loadPocketTestApi({
    'pocket-ide-v3': JSON.stringify({ html: legacyHtml, css: 'body{}', js: 'console.log(1)' }),
  });
  assert.equal(api.hasScriptTag(legacyHtml), false);
  assert.equal(api.hasScriptTag('<script src="script.js"></script>'), true);
});

test('Full formatters beautify minified HTML, CSS, and JS while preserving pre and for loops', () => {
  const { api } = loadPocketTestApi();

  const cssOut = api.fmtCSS('body{color:red;background:url("a;b");}.card{display:flex;padding:8px;}');
  assert.equal(
    cssOut,
    'body {\n  color: red;\n  background: url("a;b");\n}\n.card {\n  display: flex;\n  padding: 8px;\n}\n'
  );

  const jsOut = api.fmtJS('function f(){for(let i=0;i<2;i++){console.log(i);}return 1;}');
  assert.ok(jsOut.includes('for(let i=0;i<2;i++){'));
  assert.ok(jsOut.includes('\n    console.log(i);\n'));
  assert.ok(jsOut.includes('return 1;\n'));

  const htmlOut = api.fmtMarkup('<div><style>body{color:red;}</style><pre>a  b</pre><script>if(1){x();}</script></div>');
  assert.ok(htmlOut.includes('  <style>\n    body {\n      color: red;\n    }\n  </style>'));
  assert.ok(htmlOut.includes('  <pre>a  b</pre>'));
  assert.ok(htmlOut.includes('  <script>\n    if(1){\n      x();\n    }\n  </script>'));
});

test('getCompletions suggests HTML tags/attrs, CSS props/values, and JS helpers', () => {
  const { api } = loadPocketTestApi();

  const htmlTag = api.getCompletions('html', '<di', 3);
  assert.ok(htmlTag && htmlTag.items.some((i: any) => i.label === '<div>'));

  const htmlAttr = api.getCompletions('html', '<div cl', 7);
  assert.ok(htmlAttr && htmlAttr.items.some((i: any) => i.label === 'class=""'));

  const cssProp = api.getCompletions('css', 'body {\n  disp', 13);
  assert.ok(cssProp && cssProp.items.some((i: any) => i.label === 'display'));

  const cssVal = api.getCompletions('css', 'body {\n  display: fl', 20);
  assert.ok(cssVal && cssVal.items.some((i: any) => i.label === 'flex'));

  const jsHelp = api.getCompletions('js', 'document.query', 14);
  assert.ok(jsHelp && jsHelp.items.some((i: any) => i.label === 'document.querySelector()'));
});

test('normalizeProj migrates legacy html/css/js into files and sanitizeFileName cleans input', () => {
  const { api } = loadPocketTestApi();
  const norm = api.normalizeProj({ id: 'p2', name: 'Old', html: '<h1>Hi</h1>', css: 'h1{}', js: 'alert(1)' });
  assert.equal(norm.files['index.html'], '<h1>Hi</h1>');
  assert.equal(norm.files['style.css'], 'h1{}');
  assert.equal(norm.files['script.js'], 'alert(1)');
  assert.equal(norm.activeFile, 'index.html');

  assert.equal(api.sanitizeFileName('  my page.html '), 'my-page.html');
  assert.equal(api.sanitizeFileName('utils'), 'utils.html');
  assert.equal(api.sanitizeFileName('app.js'), 'app.js');
  assert.equal(api.sanitizeFileName('...'), '');
  assert.equal(api.sanitizeFileName('style.css '), 'style.css');
});

test('Regression fixes: inline script highlight, minified HTML, JS regexes, and CSS pseudo-selectors', () => {
  const { api } = loadPocketTestApi();

  // 1. hlHTML should highlight JS inside <script> and not treat < b as an HTML tag
  const hl = api.hlHTML('<script>if (a < b && c > d) { const s = "ok"; }</script>');
  assert.ok(hl.includes('<span class="kw">if</span>'));
  assert.ok(!hl.includes('<span class="tg">b'));

  // 2. fmtMarkup splits zero-whitespace minified HTML and preserves comments
  const minHtml = api.fmtMarkup('<div><!-- <b>keep</b> --><p>One</p><p>Two</p></div>');
  assert.equal(
    minHtml,
    '<div>\n  <!-- <b>keep</b> -->\n  <p>One</p>\n  <p>Two</p>\n</div>\n'
  );

  // 3. fmtJS and fmtBraces preserve regex literals & template strings with braces/semicolons
  const jsRe = api.fmtJS('const r = /[{};]/g;const x = 1;');
  assert.equal(jsRe, 'const r = /[{};]/g;\nconst x = 1;\n');
  const braced = api.fmtBraces('const t = `a{b`;\nconst r = /\\{c/;\nconst y = 1;');
  assert.equal(braced, 'const t = `a{b`;\nconst r = /\\{c/;\nconst y = 1;');

  // 4. fmtCSS preserves multi-line pseudo-class selectors inside @media
  const cssPseudo = api.fmtCSS('@media (min-width:600px){a:hover,button:focus{color:red;}}');
  assert.ok(cssPseudo.includes('a:hover,'));
  assert.ok(!cssPseudo.includes('a: hover'));
});

test('inlineLinksAndScripts embeds local iframe pages via srcdoc and prevents recursion loops', () => {
  const { api } = loadPocketTestApi({
    'pocket-ide-projects-v1': JSON.stringify({
      activeId: 'p1',
      projects: [{
        id: 'p1',
        name: 'Frames',
        files: {
          'index.html': '<h1>Main</h1><iframe src="table.html" width="200"></iframe>',
          'table.html': '<table><tr><td>Rohan</td></tr></table><iframe src="index.html"></iframe>',
          'style.css': 'table { color: blue; }',
        },
        activeFile: 'index.html',
      }],
    }),
  });

  const out = api.inlineLinksAndScripts('<h1>Main</h1><iframe src="table.html" width="200"></iframe>');
  assert.ok(out.includes('srcdoc="'));
  assert.ok(out.includes('<table><tr><td>Rohan</td></tr></table>'));
  assert.ok(!out.includes('src="table.html"'));
});

test('Learning Module has 3 syllabus parts (5 lessons each), enforces test lock, grades tests, and validates IDE tasks', () => {
  const { api } = loadPocketTestApi();

  assert.equal(api.LEARN_PARTS.length, 3);
  assert.deepEqual([...api.LEARN_PARTS.map((p: any) => p.id)], ['p1', 'p2', 'p3']);
  for (const part of api.LEARN_PARTS) {
    assert.equal(part.lessons.length, 5, `${part.id} should have 5 lessons`);
    assert.ok(part.test && part.test.questions.length >= 8, `${part.id} test should have >= 8 questions`);
    assert.ok(part.test.task && part.test.task.starter, `${part.id} test should include hands-on IDE task`);
  }

  // Test unlock check
  assert.equal(api.isTestUnlocked('p1', { 'p1-1': true, 'p1-2': true }), false);
  assert.equal(
    api.isTestUnlocked('p1', { 'p1-1': true, 'p1-2': true, 'p1-3': true, 'p1-4': true, 'p1-5': true }),
    true
  );

  // Test grading (MCQ + trimmed/case-insensitive fill-in-the-blank + code spot)
  const p1Test = api.LEARN_PARTS[0].test;
  const fullAns: Record<string, any> = {
    't1-1': 1,
    't1-2': 1,
    't1-3': 1,
    't1-4': 2,
    't1-5': '  Container  ',
    't1-6': '.HTML',
    't1-7': 1,
    't1-8': 2,
  };
  const perfect = api.gradePartTest(p1Test, fullAns);
  assert.equal(perfect.score, 8);
  assert.equal(perfect.total, 8);
  assert.equal(perfect.passed, true);

  const partial = api.gradePartTest(p1Test, { 't1-1': 0, 't1-5': 'empty' });
  assert.equal(partial.score, 0);
  assert.equal(partial.passed, false);
  assert.ok(partial.details[0].exp.length > 0);

  // Hands-on IDE task checks: starter code fails, completed solutions pass
  assert.equal(api.checkIdeTask('p1', api.LEARN_PARTS[0].test.task.starter).passed, false);
  assert.equal(
    api.checkIdeTask('p1', {
      'index.html': '<h1>Formulas</h1><hr><p>H<sub>2</sub>O <mark>note</mark></p>',
      'style.css': 'body { background-color: lightyellow; color: navy; }',
    }).passed,
    true
  );

  assert.equal(api.checkIdeTask('p2', api.LEARN_PARTS[1].test.task.starter).passed, false);
  assert.equal(
    api.checkIdeTask('p2', {
      'index.html': '<table><caption>Marks</caption><tr><th>Name</th></tr><tr><td>Rohan</td></tr></table><ol><li>Math</li></ol>',
      'style.css': 'table, th, td { border: 1px solid #000; border-collapse: collapse; } th, td { padding: 10px; }',
    }).passed,
    true
  );

  assert.equal(api.checkIdeTask('p3', api.LEARN_PARTS[2].test.task.starter).passed, false);
  assert.equal(
    api.checkIdeTask('p3', {
      'index.html': '<form><fieldset><legend>Day</legend><select><option>1</option></select><textarea></textarea><input type="submit"><input type="reset"></fieldset></form>',
    }).passed,
    true
  );
});

test('All syllabus lesson playground snippets and task starters lint with zero HTML/CSS errors', () => {
  const { api } = loadPocketTestApi();
  for (const part of api.LEARN_PARTS) {
    for (const lesson of part.lessons) {
      for (const [fn, code] of Object.entries(lesson.playground.files)) {
        const errs = fn.endsWith('.css') ? api.lintCSS(code, fn) : api.lintHTML(code, fn);
        assert.equal(errs.length, 0, `${lesson.id} ${fn} lint failed: ${JSON.stringify(errs)}`);
      }
    }
    for (const [fn, code] of Object.entries(part.test.task.starter)) {
      const errs = fn.endsWith('.css') ? api.lintCSS(code, fn) : api.lintHTML(code, fn);
      assert.equal(errs.length, 0, `${part.id} task starter ${fn} lint failed: ${JSON.stringify(errs)}`);
    }
  }
});

test('shouldSkipSplash and buildReportMailto validate inputs and target manishcoderx@gmail.com', () => {
  const { api } = loadPocketTestApi();
  assert.equal(api.shouldSkipSplash('', false, false), false);
  assert.equal(api.shouldSkipSplash('?autostart=1', false, false), true);
  assert.equal(api.shouldSkipSplash('?foo=1&autostart=1&bar=2', false, false), true);
  assert.equal(api.shouldSkipSplash('', true, false), true);
  assert.equal(api.shouldSkipSplash('', false, true), true);

  const invalid = api.buildReportMailto({ category: 'Bug Report', message: '   ' });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /description/i);

  const valid = api.buildReportMailto({
    category: 'UI / Layout Glitch',
    subject: 'Header wrap',
    message: 'Buttons shifted on phone.',
    context: 'Screen: 360x780 | Theme: onedark',
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.email, 'manishcoderx@gmail.com');
  assert.equal(valid.subject, '[LordLab UI / Layout Glitch] Header wrap');
  assert.match(valid.body, /App: LordLab/);
  assert.match(valid.body, /Screen: 360x780/);
  assert.ok(valid.mailto.startsWith('mailto:manishcoderx@gmail.com?subject='));
});

test('parseSavedPrefs migrates legacy auto-saved 14px font size to 12px while keeping custom sizes', () => {
  const { api } = loadPocketTestApi();
  assert.equal(api.parseSavedPrefs(null).fs, 12);
  assert.equal(api.parseSavedPrefs(JSON.stringify({ theme: 'dracula', fs: 14 })).fs, 12);
  assert.equal(api.parseSavedPrefs(JSON.stringify({ theme: 'dracula', fs: 14 })).theme, 'dracula');
  assert.equal(api.parseSavedPrefs(JSON.stringify({ fs: 16 })).fs, 16);
  assert.equal(api.parseSavedPrefs(JSON.stringify({ fs: 14, fsV: 2 })).fs, 14);
  assert.equal(api.parseSavedPrefs(JSON.stringify({ fs: 6 })).fs, 10);
});

test('Learning Cheat Sheet, Certificate unlock/HTML, Reset Progress, and backup merge work correctly', () => {
  const { api } = loadPocketTestApi();

  // Cheat sheet covers all 3 parts and produces printable standalone HTML
  const cs = api.buildCheatSheetHtml();
  assert.ok(cs.includes('Part I'));
  assert.ok(cs.includes('Part II'));
  assert.ok(cs.includes('Part III'));
  assert.ok(cs.includes('border-collapse: collapse'));

  // Certificate remains locked until all 3 End-of-Chapter Tests pass
  const partialStats = api.getCertificateStats({
    testResults: {
      p1: { score: 7, total: 8, passed: true },
      p2: { score: 3, total: 8, passed: false },
    },
  });
  assert.equal(partialStats.unlocked, false);
  assert.equal(partialStats.passedCount, 1);

  const fullStats = api.getCertificateStats({
    testResults: {
      p1: { score: 7, total: 8, passed: true },
      p2: { score: 8, total: 8, passed: true },
      p3: { score: 6, total: 8, passed: true },
    },
  });
  assert.equal(fullStats.unlocked, true);
  assert.equal(fullStats.passedCount, 3);
  assert.equal(fullStats.totalScore, 21);
  assert.equal(fullStats.totalMax, 24);

  // Certificate HTML escapes student name and displays combined score
  const certHtml = api.buildCertificateHtml({
    studentName: 'Aarav <Sharma>',
    schoolName: 'Guwahati Public School',
    dateStr: 'Dec 1, 2026',
    stats: fullStats,
  });
  assert.ok(certHtml.includes('Aarav &lt;Sharma&gt;'));
  assert.ok(certHtml.includes('Guwahati Public School'));
  assert.ok(certHtml.includes('21 / 24'));

  // Reset clears lesson & test progress cleanly
  const reset = api.resetLearnState();
  assert.equal(reset.activePart, 'p1');
  assert.equal(reset.activeItem, 'p1-1');
  assert.equal(Object.keys(reset.completed).length, 0);
  assert.equal(Object.keys(reset.testResults).length, 0);

  // Backup merge combines progress across devices without losing local completed lessons
  const merged = api.mergeLearnBackup(
    { activePart: 'p1', activeItem: 'p1-2', completed: { 'p1-1': true }, testResults: {} },
    { completed: { 'p1-2': true }, testResults: { p1: { score: 8, total: 8, passed: true } }, studentName: 'Riya' }
  );
  assert.equal(merged.completed['p1-1'], true);
  assert.equal(merged.completed['p1-2'], true);
  assert.equal(merged.testResults.p1.passed, true);
  assert.equal(merged.studentName, 'Riya');
});




