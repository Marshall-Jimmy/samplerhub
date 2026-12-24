// Codemod: extract PURE-STATIC inline styles into a sibling CSS Module.
// Only touches `style={{ ... }}` where every value is a literal (no JS expressions).
// Dynamic / conditional / CSS-custom-property styles are left untouched.
//
// Usage:
//   node scripts/bench/extract-inline-styles.mjs <path/to/Component.tsx> [--apply]
// Dry-run prints a summary + generated CSS; --apply writes the tsx and .module.css.
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
const APPLY = process.argv.includes('--apply');
if (!file) { console.error('Usage: extract-inline-styles.mjs <file.tsx> [--apply]'); process.exit(2); }

const src = fs.readFileSync(file, 'utf8');
const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const UNITLESS = new Set([
  'animationIterationCount','aspectRatio','borderImageOutset','borderImageSlice','borderImageWidth',
  'boxFlex','boxFlexGroup','boxOrdinalGroup','columnCount','columns','flex','flexGrow','flexPositive',
  'flexShrink','flexNegative','flexOrder','gridArea','gridRow','gridRowEnd','gridRowSpan','gridRowStart',
  'gridColumn','gridColumnEnd','gridColumnSpan','gridColumnStart','fontWeight','lineClamp','lineHeight',
  'opacity','order','orphans','scale','tabSize','widows','zIndex','zoom','fillOpacity','floodOpacity',
  'stopOpacity','strokeDasharray','strokeDashoffset','strokeMiterlimit','strokeOpacity','strokeWidth',
]);

function propToCss(name) {
  return name.replace(/([A-Z])/g, '-$1').toLowerCase();
}

function literalValue(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return { ok: true, css: node.text };
  }
  if (ts.isNumericLiteral(node)) {
    return { ok: true, css: node.text };
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword) {
    return { ok: true, css: node.getText(sf) };
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
    return { ok: true, css: '-' + node.operand.text };
  }
  return { ok: false };
}

function styleToCss(obj) {
  const decls = [];
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) return null;
    const name = prop.name.getText(sf).replace(/^['"]|['"]$/g, '');
    if (name.startsWith('--')) return null; // CSS var injection = dynamic by design
    const val = literalValue(prop.initializer);
    if (!val.ok) return null;
    let v = val.css;
    if (ts.isNumericLiteral(prop.initializer) || (ts.isPrefixUnaryExpression(prop.initializer) && ts.isNumericLiteral(prop.initializer.operand))) {
      if (!UNITLESS.has(name) && v !== '0') v += 'px';
    }
    decls.push(`  ${propToCss(name)}: ${v};`);
  }
  return decls.length ? decls.join('\n') : null;
}

function findClassName(attributes) {
  for (const a of attributes) {
    if (ts.isJsxAttribute(a) && a.name.getText(sf) === 'className') return a;
  }
  return null;
}

// color for className expression -> merged template literal
function mergeClassName(existing, clsExpr) {
  if (!existing) return `className={${clsExpr}}`;
  const init = existing.initializer;
  if (!init) return `className={${clsExpr}}`;
  if (ts.isStringLiteral(init)) {
    return `className={\`${init.text} \${${clsExpr}}\`}`;
  }
  if (ts.isJsxExpression(init) && init.expression) {
    const e = init.expression;
    if (ts.isStringLiteral(e)) return `className={\`${e.text} \${${clsExpr}}\`}`;
    if (ts.isNoSubstitutionTemplateLiteral(e)) return `className={\`${e.text} \${${clsExpr}}\`}`;
    const txt = e.getText(sf);
    return `className={\`\${${txt}} \${${clsExpr}}\`}`;
  }
  return `className={\`\${${init.getText(sf)}} \${${clsExpr}}\`}`;
}

// Ant Design components carry their own class-level styles; an inline style on
// them intentionally overrides those (inline specificity > class), so lifting it
// to a class would let AntD's styles win and change computed styles. Keep them.
const antdComponents = new Set();
for (const st of sf.statements) {
  if (ts.isImportDeclaration(st) && st.moduleSpecifier.text === 'antd' &&
      st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
    for (const el of st.importClause.namedBindings.elements) antdComponents.add(el.name.text);
  }
}

const edits = []; // { start, end, text }
const sigToClass = new Map();
const classRules = []; // { cls, css, lines: [] }
let extracted = 0, dynamic = 0, antdKept = 0;

function visit(node) {
  if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.attributes) {
    const tag = node.tagName.getText(sf);
    const attrs = node.attributes.properties;
    let styleAttr = null;
    for (const a of attrs) {
      if (ts.isJsxAttribute(a) && a.name.getText(sf) === 'style') { styleAttr = a; break; }
    }
    if (styleAttr && antdComponents.has(tag)) { antdKept++; }
    else if (styleAttr && styleAttr.initializer && ts.isJsxExpression(styleAttr.initializer)) {
      const expr = styleAttr.initializer.expression;
      if (expr && ts.isObjectLiteralExpression(expr)) {
        const css = styleToCss(expr);
        if (css) {
          let cls = sigToClass.get(css);
          if (!cls) {
            cls = `c${classRules.length + 1}`;
            sigToClass.set(css, cls);
            classRules.push({ cls, css, lines: [] });
          }
          const line = sf.getLineAndCharacterOfPosition(styleAttr.getStart(sf)).line + 1;
          classRules.find(r => r.cls === cls).lines.push(line);
          const clsExpr = `s.${cls}`;
          const cn = findClassName(attrs);
          if (cn) {
            // remove the style attribute (include leading whitespace on same line if any)
            let sStart = styleAttr.getFullStart();
            // swallow preceding whitespace up to previous token if it's spaces/tabs only
            const before = src.slice(sStart, styleAttr.getStart(sf));
            if (/^[ \t]*$/.test(before)) sStart = styleAttr.getStart(sf);
            edits.push({ start: sStart, end: styleAttr.getEnd(), text: '' });
            edits.push({ start: cn.getStart(sf), end: cn.getEnd(), text: mergeClassName(cn, clsExpr) });
          } else {
            edits.push({ start: styleAttr.getStart(sf), end: styleAttr.getEnd(), text: `className={${clsExpr}}` });
          }
          extracted++;
        } else dynamic++;
      } else dynamic++;
    }
  }
  ts.forEachChild(node, visit);
}
visit(sf);

const base = path.basename(file, '.tsx');
const cssName = `${base}.module.css`;
const cssFile = path.join(path.dirname(file), cssName);
const cssBody = classRules.map(r => `/* lines: ${r.lines.join(', ')} */\n.${r.cls} {\n${r.css}\n}`).join('\n\n') + '\n';

// Choose an import alias that does not collide with ANY identifier declared in
// the file (top-level OR local bindings / arrow params), to avoid shadowing.
const usedIds = new Set();
for (const m of src.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) usedIds.add(m[1]);
for (const m of src.matchAll(/\(([^()]*)\)\s*=>/g)) {
  for (const p of m[1].split(',')) { const id = p.trim().split(/[:=]/)[0].trim(); if (/^[A-Za-z_$][\w$]*$/.test(id)) usedIds.add(id); }
}
for (const m of src.matchAll(/^import\s+([A-Za-z_$][\w$]*)\s/gm)) usedIds.add(m[1]);
for (const m of src.matchAll(/^(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) usedIds.add(m[1]);
for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g)) usedIds.add(m[1]);
let alias = 's';
for (const cand of ['s', 'sInline', 'sExt', 'inlineStyles']) {
  if (!usedIds.has(cand)) { alias = cand; break; }
}
// Rewrite class expressions to use the chosen alias.
if (alias !== 's') {
  for (const e of edits) e.text = e.text.replace(/\bs\.c\d+/g, m => m.replace('s.', `${alias}.`));
}

console.log(`FILE ${file}`);
console.log(`  extracted ${extracted} static inline styles -> ${classRules.length} unique classes`);
console.log(`  left untouched ${dynamic} dynamic / CSS-var inline styles`);
console.log(`  kept ${antdKept} inline styles on Ant Design components`);
console.log(`  CSS module: ${cssFile} (alias ${alias}, ${cssBody.split('\n').length} lines)`);
if (!APPLY) {
  console.log('--- GENERATED CSS (dry-run) ---');
  console.log(cssBody);
  process.exit(0);
}
if (extracted === 0) { console.log('SKIP (no static inline styles)'); process.exit(0); }

// Apply edits from end to start
edits.sort((a, b) => b.start - a.start);
let out = src;
for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

// Insert import right after the last top-level ImportDeclaration (AST end offset),
// so multi-line imports are never split.
const importLine = `import ${alias} from './${cssName}';`;
if (!out.includes(importLine)) {
  let lastEnd = 0;
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) lastEnd = Math.max(lastEnd, st.getEnd());
  }
  // lastEnd is based on original `src`; recompute insert position in `out` by
  // applying only the edits that occur before lastEnd.
  const preEdits = edits.filter(e => e.start < lastEnd).sort((a, b) => b.start - a.start);
  let insertPos = lastEnd;
  for (const e of preEdits) insertPos += e.text.length - (e.end - e.start);
  out = out.slice(0, insertPos) + '\n' + importLine + out.slice(insertPos);
}

fs.writeFileSync(file, out, 'utf8');
fs.writeFileSync(cssFile, cssBody, 'utf8');
console.log('APPLIED');
