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

const edits = []; // { start, end, text }
const sigToClass = new Map();
const classRules = []; // { cls, css, lines: [] }
let extracted = 0, dynamic = 0;

function visit(node) {
  if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.attributes) {
    const attrs = node.attributes.properties;
    let styleAttr = null;
    for (const a of attrs) {
      if (ts.isJsxAttribute(a) && a.name.getText(sf) === 'style') { styleAttr = a; break; }
    }
    if (styleAttr && styleAttr.initializer && ts.isJsxExpression(styleAttr.initializer)) {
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
const cssFile = path.join(path.dirname(file), `${base}.module.css`);
const cssBody = classRules.map(r => `/* lines: ${r.lines.join(', ')} */\n.${r.cls} {\n${r.css}\n}`).join('\n\n') + '\n';

console.log(`FILE ${file}`);
console.log(`  extracted ${extracted} static inline styles -> ${classRules.length} unique classes`);
console.log(`  left untouched ${dynamic} dynamic / CSS-var inline styles`);
console.log(`  CSS module: ${cssFile} (${cssBody.split('\n').length} lines)`);
if (!APPLY) {
  console.log('--- GENERATED CSS (dry-run) ---');
  console.log(cssBody);
  process.exit(0);
}

// Apply edits from end to start
edits.sort((a, b) => b.start - a.start);
let out = src;
for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

// Insert import after last existing import
const importLine = `import s from './${base}.module.css';\n`;
if (!out.includes(importLine)) {
  const lines = out.split('\n');
  let lastImport = -1;
  for (let i = 0; i < lines.length; i++) if (/^import\s/.test(lines[i])) lastImport = i;
  lines.splice(lastImport + 1, 0, importLine.trimEnd());
  out = lines.join('\n');
}

fs.writeFileSync(file, out, 'utf8');
fs.writeFileSync(cssFile, cssBody, 'utf8');
console.log('APPLIED');
